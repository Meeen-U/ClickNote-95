"""PostgreSQL データモデル定義（将来のマルチユーザー化に備え user_id を保持）。"""

from datetime import date, datetime, timezone
from uuid import uuid4

from sqlalchemy import Boolean, Date, DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _new_uuid() -> str:
    return str(uuid4())


class PracticeRecord(Base):
    """練習記録テーブル（PRACTICE_RECORD）。"""

    __tablename__ = "practice_record"

    record_id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_new_uuid)
    user_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    client_session_id: Mapped[str] = mapped_column(
        String(64), nullable=False, unique=True, index=True
    )
    practiced_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False)
    source_type: Mapped[str] = mapped_column(String(16), nullable=False, default="FREE")
    menu_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    step_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    has_skip: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class UserSettings(Base):
    """ユーザー設定テーブル（USER_SETTINGS）。"""

    __tablename__ = "user_settings"

    user_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    click_sound: Mapped[str] = mapped_column(String(32), nullable=False, default="electronic")
    click_volume: Mapped[int] = mapped_column(Integer, nullable=False, default=80)
    drum_volume: Mapped[int] = mapped_column(Integer, nullable=False, default=80)
    count_in_bars: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow
    )
