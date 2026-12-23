"""練習メニュー（practice_menu / practice_step）の合計時間計算・CRUD ロジック。"""

from collections.abc import Sequence
from datetime import datetime, timezone
import json
import math
from typing import Protocol

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session, selectinload

from app.models import PracticeMenu, PracticeStep, Song
from app.schemas import (
    MenuCreate,
    MenuDetailResponse,
    MenuSummaryResponse,
    MenuUpdate,
    PracticeStepInput,
)

# 4分音符＝BPM基準における 1 小節あたりの 4 分音符換算拍数（設計書 第5章）
QUARTER_BEATS_PER_BAR: dict[str, float] = {
    "2/4": 2.0,
    "3/4": 3.0,
    "4/4": 4.0,
    "5/4": 5.0,
    "6/8": 3.0,
    "7/8": 3.5,
}

DUPLICATE_MENU_SUFFIX = " (コピー)"
MAX_MENU_NAME_LENGTH = 100
_SECONDS_EPSILON = 1e-6


class StepDurationFields(Protocol):
    """合計時間計算に必要なステップ属性プロトコル。"""

    duration_type: str
    duration_value: int
    bpm_mode: str
    bpm_fixed: int
    bpm_start: int
    bpm_end: int
    bpm_step: int
    bpm_interval_unit: str
    bpm_interval_value: int
    time_signature: str
    repeat_count: int
    is_rest: bool


class InvalidSongReferenceError(Exception):
    """存在しない、または他ユーザーが所有する song_id が参照された場合の例外。"""

    def __init__(self, song_ids: list[str]) -> None:
        self.song_ids = song_ids
        super().__init__(f"無効な曲IDが指定されました: {', '.join(song_ids)}")


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def calculate_step_single_duration_sec(step: StepDurationFields) -> float:
    """1 ステップの 1 周分所要秒数（浮動小数点）を計算する純粋関数。"""
    if step.duration_type == "TIME":
        return float(step.duration_value)

    quarter_beats = QUARTER_BEATS_PER_BAR[step.time_signature]
    if step.is_rest or step.bpm_mode == "FIXED":
        return step.duration_value * quarter_beats * 60.0 / step.bpm_fixed

    # TRAINER かつ BARS: 小節ごとに所要秒数を累積し、条件到達後の次小節頭で昇速する
    current_bpm = step.bpm_start
    bars_in_stage = 0
    elapsed_sec = 0.0
    total_sec = 0.0

    for _ in range(step.duration_value):
        bar_sec = quarter_beats * 60.0 / current_bpm
        total_sec += bar_sec
        bars_in_stage += 1
        elapsed_sec += bar_sec

        if current_bpm < step.bpm_end:
            should_step_up = (
                bars_in_stage >= step.bpm_interval_value
                if step.bpm_interval_unit == "bars"
                else elapsed_sec + _SECONDS_EPSILON >= step.bpm_interval_value
            )
            if should_step_up:
                current_bpm = min(step.bpm_end, current_bpm + step.bpm_step)
                bars_in_stage = 0
                elapsed_sec = 0.0

    return total_sec


def calculate_menu_total_duration_sec(steps: Sequence[StepDurationFields]) -> int:
    """全ステップの合計秒数（繰り返し考慮、JS Math.round と一致する四捨五入）を計算する純粋関数。"""
    total = 0.0
    for step in steps:
        total += calculate_step_single_duration_sec(step) * step.repeat_count
    if total <= 0:
        return 0
    return math.floor(total + 0.5 + 1e-9)


def build_duplicated_menu_name(original_name: str) -> str:
    """複製メニュー名を生成する（末尾に ' (コピー)' を付与、100文字以内へ切り詰め）。"""
    max_prefix_len = MAX_MENU_NAME_LENGTH - len(DUPLICATE_MENU_SUFFIX)
    prefix = original_name[:max_prefix_len]
    return f"{prefix}{DUPLICATE_MENU_SUFFIX}"


def _validate_song_references(
    db: Session,
    user_id: str,
    steps: Sequence[PracticeStepInput],
) -> None:
    """ステップが参照する全 song_id がログインユーザー所有で実在することを検証する。"""
    song_ids = {step.song_id for step in steps if step.song_id is not None}
    if not song_ids:
        return

    owned_ids = set(
        db.scalars(
            select(Song.song_id).where(
                Song.user_id == user_id,
                Song.song_id.in_(song_ids),
            )
        ).all()
    )
    invalid_ids = sorted(song_ids - owned_ids)
    if invalid_ids:
        raise InvalidSongReferenceError(invalid_ids)


def _build_step_models(
    menu_id: str,
    user_id: str,
    steps: Sequence[PracticeStepInput],
) -> list[PracticeStep]:
    """入力ステップ列から sort_order 0..n-1 正規化済みの ORM モデル列を生成する。"""
    return [
        PracticeStep(
            menu_id=menu_id,
            user_id=user_id,
            sort_order=idx,
            song_id=step.song_id,
            name=step.name,
            memo=step.memo,
            duration_type=step.duration_type,
            duration_value=step.duration_value,
            bpm_mode=step.bpm_mode,
            bpm_fixed=step.bpm_fixed,
            bpm_start=step.bpm_start,
            bpm_end=step.bpm_end,
            bpm_step=step.bpm_step,
            bpm_interval_unit=step.bpm_interval_unit,
            bpm_interval_value=step.bpm_interval_value,
            time_signature=step.time_signature,
            accent_beats=json.dumps(step.accent_beats),
            subdivision=step.subdivision,
            swing_percent=step.swing_percent,
            mute_enabled=step.mute_enabled,
            mute_sound_bars=step.mute_sound_bars,
            mute_silent_bars=step.mute_silent_bars,
            drum_enabled=step.drum_enabled,
            drum_pattern=step.drum_pattern,
            drum_volume=step.drum_volume,
            drum_fill_interval=step.drum_fill_interval,
            drum_humanize=step.drum_humanize,
            drum_click_overlay=step.drum_click_overlay,
            repeat_count=step.repeat_count,
            record_max_bpm=step.record_max_bpm,
            record_success_count=step.record_success_count,
            is_rest=step.is_rest,
        )
        for idx, step in enumerate(steps)
    ]


def _load_menu_with_steps(
    db: Session,
    user_id: str,
    menu_id: str,
) -> PracticeMenu | None:
    stmt = (
        select(PracticeMenu)
        .options(selectinload(PracticeMenu.steps))
        .where(PracticeMenu.menu_id == menu_id, PracticeMenu.user_id == user_id)
    )
    return db.scalar(stmt)


def list_menus(db: Session, user_id: str) -> list[MenuSummaryResponse]:
    """ログインユーザーのメニュー一覧サマリーを更新日時降順で返す。"""
    stmt = (
        select(
            PracticeMenu.menu_id,
            PracticeMenu.name,
            func.count(PracticeStep.step_id).label("step_count"),
            PracticeMenu.total_duration_sec,
            PracticeMenu.created_at,
            PracticeMenu.updated_at,
        )
        .outerjoin(PracticeStep, PracticeStep.menu_id == PracticeMenu.menu_id)
        .where(PracticeMenu.user_id == user_id)
        .group_by(
            PracticeMenu.menu_id,
            PracticeMenu.name,
            PracticeMenu.total_duration_sec,
            PracticeMenu.created_at,
            PracticeMenu.updated_at,
        )
        .order_by(PracticeMenu.updated_at.desc(), PracticeMenu.created_at.desc())
    )
    rows = db.execute(stmt).all()
    return [
        MenuSummaryResponse(
            menu_id=row.menu_id,
            name=row.name,
            step_count=int(row.step_count),
            total_duration_sec=row.total_duration_sec,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )
        for row in rows
    ]


def get_menu_detail(
    db: Session,
    user_id: str,
    menu_id: str,
) -> MenuDetailResponse | None:
    """メニュー詳細（steps を sort_order 昇順で含む）を返す。"""
    menu = _load_menu_with_steps(db=db, user_id=user_id, menu_id=menu_id)
    if menu is None:
        return None
    return MenuDetailResponse.model_validate(menu)


def create_menu(
    db: Session,
    user_id: str,
    payload: MenuCreate,
) -> MenuDetailResponse:
    """練習メニューと全ステップを新規作成する（合計時間はサーバー側で計算）。"""
    _validate_song_references(db=db, user_id=user_id, steps=payload.steps)

    now = _utcnow()
    total_duration_sec = calculate_menu_total_duration_sec(payload.steps)
    menu = PracticeMenu(
        user_id=user_id,
        name=payload.name,
        total_duration_sec=total_duration_sec,
        created_at=now,
        updated_at=now,
    )
    db.add(menu)
    db.flush()

    if payload.steps:
        db.add_all(_build_step_models(menu.menu_id, user_id, payload.steps))

    db.commit()
    created = _load_menu_with_steps(db=db, user_id=user_id, menu_id=menu.menu_id)
    assert created is not None
    return MenuDetailResponse.model_validate(created)


def update_menu(
    db: Session,
    user_id: str,
    menu_id: str,
    payload: MenuUpdate,
) -> MenuDetailResponse | None:
    """メニュー名・全ステップをトランザクション内で一括更新する。"""
    menu = db.scalar(
        select(PracticeMenu).where(
            PracticeMenu.menu_id == menu_id,
            PracticeMenu.user_id == user_id,
        )
    )
    if menu is None:
        return None

    # 既存ステップを削除する前に song_id の所有・存在を検証する
    _validate_song_references(db=db, user_id=user_id, steps=payload.steps)

    menu.name = payload.name
    menu.total_duration_sec = calculate_menu_total_duration_sec(payload.steps)
    menu.updated_at = _utcnow()

    db.execute(delete(PracticeStep).where(PracticeStep.menu_id == menu.menu_id))
    db.flush()
    if payload.steps:
        db.add_all(_build_step_models(menu.menu_id, user_id, payload.steps))

    db.commit()
    db.expire_all()
    updated = _load_menu_with_steps(db=db, user_id=user_id, menu_id=menu.menu_id)
    assert updated is not None
    return MenuDetailResponse.model_validate(updated)


def duplicate_menu(
    db: Session,
    user_id: str,
    menu_id: str,
) -> MenuDetailResponse | None:
    """既存メニューと全ステップを複製する（合計時間は再計算して保存）。"""
    original = _load_menu_with_steps(db=db, user_id=user_id, menu_id=menu_id)
    if original is None:
        return None

    ordered_steps = sorted(original.steps, key=lambda step: step.sort_order)
    now = _utcnow()
    copied_menu = PracticeMenu(
        user_id=user_id,
        name=build_duplicated_menu_name(original.name),
        total_duration_sec=calculate_menu_total_duration_sec(ordered_steps),
        created_at=now,
        updated_at=now,
    )
    db.add(copied_menu)
    db.flush()

    copied_steps = [
        PracticeStep(
            menu_id=copied_menu.menu_id,
            user_id=user_id,
            sort_order=idx,
            song_id=step.song_id,
            name=step.name,
            memo=step.memo,
            duration_type=step.duration_type,
            duration_value=step.duration_value,
            bpm_mode=step.bpm_mode,
            bpm_fixed=step.bpm_fixed,
            bpm_start=step.bpm_start,
            bpm_end=step.bpm_end,
            bpm_step=step.bpm_step,
            bpm_interval_unit=step.bpm_interval_unit,
            bpm_interval_value=step.bpm_interval_value,
            time_signature=step.time_signature,
            accent_beats=step.accent_beats,
            subdivision=step.subdivision,
            swing_percent=step.swing_percent,
            mute_enabled=step.mute_enabled,
            mute_sound_bars=step.mute_sound_bars,
            mute_silent_bars=step.mute_silent_bars,
            drum_enabled=step.drum_enabled,
            drum_pattern=step.drum_pattern,
            drum_volume=step.drum_volume,
            drum_fill_interval=step.drum_fill_interval,
            drum_humanize=step.drum_humanize,
            drum_click_overlay=step.drum_click_overlay,
            repeat_count=step.repeat_count,
            record_max_bpm=step.record_max_bpm,
            record_success_count=step.record_success_count,
            is_rest=step.is_rest,
        )
        for idx, step in enumerate(ordered_steps)
    ]
    if copied_steps:
        db.add_all(copied_steps)

    db.commit()
    loaded = _load_menu_with_steps(db=db, user_id=user_id, menu_id=copied_menu.menu_id)
    assert loaded is not None
    return MenuDetailResponse.model_validate(loaded)


def delete_menu(db: Session, user_id: str, menu_id: str) -> bool:
    """練習メニューを削除する（配下のステップは ON DELETE CASCADE で削除）。"""
    menu = db.scalar(
        select(PracticeMenu).where(
            PracticeMenu.menu_id == menu_id,
            PracticeMenu.user_id == user_id,
        )
    )
    if menu is None:
        return False

    db.delete(menu)
    db.commit()
    return True
