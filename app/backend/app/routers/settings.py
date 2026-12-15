"""ユーザー設定の取得・更新 API ルーター。"""

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.auth import AuthenticatedUser, get_current_user
from app.database import iter_db_session
from app.schemas import UserSettingsResponse, UserSettingsUpdate
from app.settings import get_user_settings, upsert_user_settings

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _get_db(request: Request):
    yield from iter_db_session(request.app.state.session_factory)


@router.get("", response_model=UserSettingsResponse)
def read_settings(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> UserSettingsResponse:
    """ログインユーザーの保存済み設定を返す（未保存時はデフォルト値）。"""
    return get_user_settings(db=db, user_id=current_user.user_id)


@router.put("", response_model=UserSettingsResponse)
def update_settings(
    payload: UserSettingsUpdate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> UserSettingsResponse:
    """ログインユーザーの設定を Upsert 保存し、保存後の設定を返す。"""
    return upsert_user_settings(
        db=db,
        user_id=current_user.user_id,
        payload=payload,
    )
