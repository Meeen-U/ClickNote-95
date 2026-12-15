"""練習時間の記録・集計・連続日数（ストリーク）算出ロジック。"""

import calendar
from collections.abc import Mapping
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import PracticeRecord
from app.schemas import (
    DailyPracticeItem,
    MonthlyPracticeResponse,
    PracticeRecordCreate,
    PracticeSummaryResponse,
)

JST = timezone(timedelta(hours=9))
DAY_RESET_HOUR = 4
STREAK_THRESHOLD_SEC = 300


class SessionIdConflictError(Exception):
    """別ユーザーの client_session_id と衝突した場合の例外。"""


def resolve_practiced_date(dt: datetime | None = None) -> date:
    """朝4:00（JST）リセット基準で練習日（practiced_date）を算出する。

    - dt が None の場合は現在 UTC 時刻を使用する。
    - dt が naive（tzinfo なし）の場合は UTC として扱う。
    - JST 00:00〜03:59 は前日分、JST 04:00〜23:59 は当日分として扱う。
    """
    target = datetime.now(timezone.utc) if dt is None else dt
    if target.tzinfo is None:
        target = target.replace(tzinfo=timezone.utc)
    jst_dt = target.astimezone(JST)
    return (jst_dt - timedelta(hours=DAY_RESET_HOUR)).date()


def calculate_streaks(
    daily_totals: Mapping[date, int],
    today_date: date,
    threshold_sec: int = STREAK_THRESHOLD_SEC,
) -> tuple[int, int]:
    """日別合計秒数マップから (current_streak_days, longest_streak_days) を算出する。

    - 1日 threshold_sec 秒以上を達成日とする。
    - current_streak_days:
      - today_date が達成日なら today_date から過去に遡る連続日数。
      - today_date が未達成でも today_date - 1日（昨日）が達成日なら、昨日から過去に遡る連続日数。
      - 昨日も未達成なら 0。
    - longest_streak_days: 過去のすべての達成日から最長の連続日数。
    """
    achieved_dates = {day for day, total_sec in daily_totals.items() if total_sec >= threshold_sec}
    if not achieved_dates:
        return 0, 0

    yesterday = today_date - timedelta(days=1)
    if today_date in achieved_dates:
        cursor = today_date
    elif yesterday in achieved_dates:
        cursor = yesterday
    else:
        cursor = None

    current_streak = 0
    while cursor is not None and cursor in achieved_dates:
        current_streak += 1
        cursor -= timedelta(days=1)

    sorted_dates = sorted(achieved_dates)
    longest_streak = 0
    run_length = 0
    prev_date: date | None = None
    for day in sorted_dates:
        if prev_date is not None and day == prev_date + timedelta(days=1):
            run_length += 1
        else:
            run_length = 1
        if run_length > longest_streak:
            longest_streak = run_length
        prev_date = day

    return current_streak, longest_streak


def get_practice_summary(
    db: Session,
    user_id: str,
    now: datetime | None = None,
) -> PracticeSummaryResponse:
    """指定ユーザーの練習時間サマリー（今日・累計・連続日数）を集計する。"""
    today_date = resolve_practiced_date(now)

    stmt = (
        select(
            PracticeRecord.practiced_date,
            func.sum(PracticeRecord.duration_sec),
        )
        .where(PracticeRecord.user_id == user_id)
        .group_by(PracticeRecord.practiced_date)
    )
    rows = db.execute(stmt).all()
    daily_totals: dict[date, int] = {row[0]: int(row[1]) for row in rows if row[1] is not None}

    today_duration_sec = daily_totals.get(today_date, 0)
    total_duration_sec = sum(daily_totals.values())
    current_streak_days, longest_streak_days = calculate_streaks(
        daily_totals=daily_totals,
        today_date=today_date,
        threshold_sec=STREAK_THRESHOLD_SEC,
    )

    return PracticeSummaryResponse(
        today_date=today_date,
        today_duration_sec=today_duration_sec,
        current_streak_days=current_streak_days,
        longest_streak_days=longest_streak_days,
        total_duration_sec=total_duration_sec,
        streak_threshold_sec=STREAK_THRESHOLD_SEC,
    )


def get_monthly_practice_daily(
    db: Session,
    user_id: str,
    year: int,
    month: int,
    now: datetime | None = None,
) -> MonthlyPracticeResponse:
    """指定年月の 1 日〜末日までの日別練習時間（ヒートマップ用）を集計する。"""
    _, last_day = calendar.monthrange(year, month)
    first_date = date(year, month, 1)
    last_date = date(year, month, last_day)
    today_date = resolve_practiced_date(now)

    stmt = (
        select(
            PracticeRecord.practiced_date,
            func.sum(PracticeRecord.duration_sec),
        )
        .where(
            PracticeRecord.user_id == user_id,
            PracticeRecord.practiced_date >= first_date,
            PracticeRecord.practiced_date <= last_date,
        )
        .group_by(PracticeRecord.practiced_date)
    )
    rows = db.execute(stmt).all()
    daily_totals: dict[date, int] = {row[0]: int(row[1]) for row in rows if row[1] is not None}

    days: list[DailyPracticeItem] = []
    for day_num in range(1, last_day + 1):
        target_date = date(year, month, day_num)
        duration_sec = daily_totals.get(target_date, 0)
        days.append(
            DailyPracticeItem(
                date=target_date,
                duration_sec=duration_sec,
                streak_qualified=duration_sec >= STREAK_THRESHOLD_SEC,
            )
        )

    return MonthlyPracticeResponse(
        year=year,
        month=month,
        today_date=today_date,
        streak_threshold_sec=STREAK_THRESHOLD_SEC,
        days=days,
    )


def create_practice_record(
    db: Session,
    user_id: str,
    payload: PracticeRecordCreate,
    now: datetime | None = None,
) -> tuple[PracticeRecord, bool]:
    """練習記録を冪等に保存する。戻り値は (PracticeRecord, duplicate)。"""
    existing = db.scalar(
        select(PracticeRecord).where(
            PracticeRecord.user_id == user_id,
            PracticeRecord.client_session_id == payload.client_session_id,
        )
    )
    if existing is not None:
        return existing, True

    practiced_date = resolve_practiced_date(payload.recorded_at if payload.recorded_at is not None else now)
    record = PracticeRecord(
        user_id=user_id,
        client_session_id=payload.client_session_id,
        practiced_date=practiced_date,
        duration_sec=payload.duration_sec,
        source_type=payload.source_type,
        menu_id=payload.menu_id,
        step_id=payload.step_id,
        completed=payload.completed,
        has_skip=payload.has_skip,
    )
    db.add(record)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        existing_after_conflict = db.scalar(
            select(PracticeRecord).where(
                PracticeRecord.user_id == user_id,
                PracticeRecord.client_session_id == payload.client_session_id,
            )
        )
        if existing_after_conflict is not None:
            return existing_after_conflict, True
        raise SessionIdConflictError("client_session_id is already used") from exc

    db.refresh(record)
    return record, False
