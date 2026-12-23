"""PostgreSQL データモデル定義（将来のマルチユーザー化に備え user_id を保持）。"""

from datetime import date, datetime, timezone
from uuid import uuid4

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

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


class Song(Base):
    """曲マスタテーブル（SONG）。"""

    __tablename__ = "song"

    song_id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_new_uuid)
    user_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    confirmed_bpm: Mapped[int] = mapped_column(Integer, nullable=False)
    musical_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    youtube_video_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    beat_offset_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow
    )


class PracticeMenu(Base):
    """練習メニューテーブル（PRACTICE_MENU）。"""

    __tablename__ = "practice_menu"

    menu_id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_new_uuid)
    user_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    total_duration_sec: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow
    )

    steps: Mapped[list["PracticeStep"]] = relationship(
        "PracticeStep",
        back_populates="menu",
        order_by="PracticeStep.sort_order",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class PracticeStep(Base):
    """練習メニューのステップテーブル（PRACTICE_STEP：M1〜M10＋曲紐づけ）。"""

    __tablename__ = "practice_step"

    step_id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_new_uuid)
    menu_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("practice_menu.menu_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False)
    song_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("song.song_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )

    # M1: 識別・メモ
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    memo: Mapped[str] = mapped_column(String(500), nullable=False, default="")

    # M2: 長さ
    duration_type: Mapped[str] = mapped_column(String(16), nullable=False, default="TIME")
    duration_value: Mapped[int] = mapped_column(Integer, nullable=False, default=60)

    # M3: BPM（固定／トレーナー）
    bpm_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="FIXED")
    bpm_fixed: Mapped[int] = mapped_column(Integer, nullable=False, default=120)
    bpm_start: Mapped[int] = mapped_column(Integer, nullable=False, default=80)
    bpm_end: Mapped[int] = mapped_column(Integer, nullable=False, default=120)
    bpm_step: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    bpm_interval_unit: Mapped[str] = mapped_column(String(16), nullable=False, default="bars")
    bpm_interval_value: Mapped[int] = mapped_column(Integer, nullable=False, default=4)

    # M4: 拍子・アクセント
    time_signature: Mapped[str] = mapped_column(String(8), nullable=False, default="4/4")
    accent_beats: Mapped[str] = mapped_column(Text, nullable=False, default="[1]")

    # M5: サブディビジョン・スウィング
    subdivision: Mapped[str] = mapped_column(String(16), nullable=False, default="quarter")
    swing_percent: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    # M6: ミュートバー
    mute_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    mute_sound_bars: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    mute_silent_bars: Mapped[int] = mapped_column(Integer, nullable=False, default=2)

    # M7: ドラムパターン
    drum_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    drum_pattern: Mapped[str] = mapped_column(String(32), nullable=False, default="8beat_1")
    drum_volume: Mapped[int] = mapped_column(Integer, nullable=False, default=80)
    drum_fill_interval: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    drum_humanize: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    drum_click_overlay: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # M8: 繰り返し
    repeat_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    # M9: 結果記録フラグ
    record_max_bpm: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    record_success_count: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # M10: 休憩ステップ
    is_rest: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    menu: Mapped["PracticeMenu"] = relationship("PracticeMenu", back_populates="steps")
