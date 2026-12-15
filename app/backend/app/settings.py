"""ユーザー設定の取得・Upsert 保存ロジック。"""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import UserSettings
from app.schemas import (
    ClickSoundType,
    CountInBarsType,
    UserSettingsResponse,
    UserSettingsUpdate,
)

DEFAULT_CLICK_SOUND: ClickSoundType = "electronic"
DEFAULT_CLICK_VOLUME: int = 80
DEFAULT_DRUM_VOLUME: int = 80
DEFAULT_COUNT_IN_BARS: CountInBarsType = 0


def get_default_user_settings() -> UserSettingsResponse:
    """未保存時に返却するデフォルトのユーザー設定を生成する。"""
    return UserSettingsResponse(
        click_sound=DEFAULT_CLICK_SOUND,
        click_volume=DEFAULT_CLICK_VOLUME,
        drum_volume=DEFAULT_DRUM_VOLUME,
        count_in_bars=DEFAULT_COUNT_IN_BARS,
    )


def get_user_settings(db: Session, user_id: str) -> UserSettingsResponse:
    """指定ユーザーの保存済み設定を返す（未保存時は DB 登録せずデフォルト値を返却）。"""
    record = db.get(UserSettings, user_id)
    if record is None:
        return get_default_user_settings()
    return UserSettingsResponse.model_validate(record)


def upsert_user_settings(
    db: Session,
    user_id: str,
    payload: UserSettingsUpdate,
) -> UserSettingsResponse:
    """指定ユーザーの設定を Upsert（新規作成または更新）し、保存後の設定を返す。"""
    record = db.get(UserSettings, user_id)
    if record is None:
        record = UserSettings(
            user_id=user_id,
            click_sound=payload.click_sound,
            click_volume=payload.click_volume,
            drum_volume=payload.drum_volume,
            count_in_bars=payload.count_in_bars,
        )
        db.add(record)
    else:
        record.click_sound = payload.click_sound
        record.click_volume = payload.click_volume
        record.drum_volume = payload.drum_volume
        record.count_in_bars = payload.count_in_bars

    try:
        db.commit()
    except IntegrityError:
        # 同時初回 PUT で主キー衝突した場合は既存レコードを再取得して更新する
        db.rollback()
        existing = db.get(UserSettings, user_id)
        if existing is None:
            raise
        existing.click_sound = payload.click_sound
        existing.click_volume = payload.click_volume
        existing.drum_volume = payload.drum_volume
        existing.count_in_bars = payload.count_in_bars
        db.commit()
        record = existing

    db.refresh(record)
    return UserSettingsResponse.model_validate(record)
