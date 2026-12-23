"""曲マスタ（song）の CRUD ロジック。"""

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Song
from app.schemas import SongCreate, SongResponse, SongUpdate


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def list_songs(db: Session, user_id: str) -> list[SongResponse]:
    """ログインユーザーの曲一覧を更新日時降順で返す。"""
    stmt = (
        select(Song)
        .where(Song.user_id == user_id)
        .order_by(Song.updated_at.desc(), Song.created_at.desc())
    )
    songs = db.scalars(stmt).all()
    return [SongResponse.model_validate(song) for song in songs]


def create_song(db: Session, user_id: str, payload: SongCreate) -> SongResponse:
    """曲を新規登録する。"""
    now = _utcnow()
    song = Song(
        user_id=user_id,
        title=payload.title,
        confirmed_bpm=payload.confirmed_bpm,
        musical_key=payload.musical_key,
        youtube_video_id=payload.youtube_video_id,
        beat_offset_ms=payload.beat_offset_ms,
        created_at=now,
        updated_at=now,
    )
    db.add(song)
    db.commit()
    db.refresh(song)
    return SongResponse.model_validate(song)


def update_song(
    db: Session,
    user_id: str,
    song_id: str,
    payload: SongUpdate,
) -> SongResponse | None:
    """指定 ID の曲を更新する（存在しない・他ユーザーなら None）。"""
    song = db.scalar(
        select(Song).where(Song.song_id == song_id, Song.user_id == user_id)
    )
    if song is None:
        return None

    song.title = payload.title
    song.confirmed_bpm = payload.confirmed_bpm
    if "musical_key" in payload.model_fields_set:
        song.musical_key = payload.musical_key
    if "youtube_video_id" in payload.model_fields_set:
        song.youtube_video_id = payload.youtube_video_id
    if "beat_offset_ms" in payload.model_fields_set:
        song.beat_offset_ms = payload.beat_offset_ms
    song.updated_at = _utcnow()
    db.commit()
    db.refresh(song)
    return SongResponse.model_validate(song)


def delete_song(db: Session, user_id: str, song_id: str) -> bool:
    """指定 ID の曲を削除する（存在しない・他ユーザーなら False）。

    紐づく practice_step.song_id は外部キー制約 ON DELETE SET NULL で NULL になる。
    """
    song = db.scalar(
        select(Song).where(Song.song_id == song_id, Song.user_id == user_id)
    )
    if song is None:
        return False

    db.delete(song)
    db.commit()
    return True
