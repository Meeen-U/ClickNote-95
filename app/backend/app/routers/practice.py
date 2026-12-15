"""練習時間の記録・サマリー取得 API ルーター。"""

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.orm import Session

from app.auth import AuthenticatedUser, get_current_user
from app.database import iter_db_session
from app.practice import (
    SessionIdConflictError,
    create_practice_record,
    get_monthly_practice_daily,
    get_practice_summary,
)
from app.schemas import (
    MonthlyPracticeResponse,
    PracticeRecordCreate,
    PracticeRecordCreateResponse,
    PracticeRecordOut,
    PracticeSummaryResponse,
)

router = APIRouter(prefix="/api/practice", tags=["practice"])


def _get_db(request: Request):
    yield from iter_db_session(request.app.state.session_factory)


@router.post(
    "/records",
    response_model=PracticeRecordCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
def post_practice_record(
    payload: PracticeRecordCreate,
    response: Response,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> PracticeRecordCreateResponse:
    """練習記録を冪等に登録し、登録レコードと最新サマリーを返す。"""
    try:
        record, duplicate = create_practice_record(
            db=db,
            user_id=current_user.user_id,
            payload=payload,
        )
    except SessionIdConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="指定された client_session_id は既に使用されています。",
        ) from exc

    if duplicate:
        response.status_code = status.HTTP_200_OK

    summary = get_practice_summary(db=db, user_id=current_user.user_id)
    return PracticeRecordCreateResponse(
        record=PracticeRecordOut.model_validate(record),
        duplicate=duplicate,
        summary=summary,
    )


@router.get("/summary", response_model=PracticeSummaryResponse)
def get_summary(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> PracticeSummaryResponse:
    """現在の練習時間サマリー（今日・累計・連続日数）を返す。"""
    return get_practice_summary(db=db, user_id=current_user.user_id)


@router.get("/daily", response_model=MonthlyPracticeResponse)
def get_daily_practice(
    year: int = Query(..., ge=2000, le=2100, description="集計対象の西暦年（2000〜2100）"),
    month: int = Query(..., ge=1, le=12, description="集計対象の月（1〜12）"),
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> MonthlyPracticeResponse:
    """指定年月の 1 日〜末日までの日別練習集計（ヒートマップ用）を返す。"""
    return get_monthly_practice_daily(
        db=db,
        user_id=current_user.user_id,
        year=year,
        month=month,
    )
