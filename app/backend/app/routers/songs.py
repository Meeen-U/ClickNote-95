"""曲リスト（BPM・キー管理）API ルーター。"""

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.auth import AuthenticatedUser, get_current_user
from app.database import iter_db_session
from app.schemas import SongCreate, SongListResponse, SongResponse, SongUpdate
from app.songs import create_song, delete_song, list_songs, update_song

router = APIRouter(prefix="/api/songs", tags=["songs"])


def _get_db(request: Request):
    yield from iter_db_session(request.app.state.session_factory)


@router.get("", response_model=SongListResponse)
def get_songs(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> SongListResponse:
    """ログインユーザーの曲一覧（更新日時降順）を返す。"""
    return SongListResponse(songs=list_songs(db=db, user_id=current_user.user_id))


@router.post(
    "",
    response_model=SongResponse,
    status_code=status.HTTP_201_CREATED,
)
def post_song(
    payload: SongCreate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> SongResponse:
    """曲を新規登録する。"""
    return create_song(db=db, user_id=current_user.user_id, payload=payload)


@router.put("/{song_id}", response_model=SongResponse)
def put_song(
    song_id: str,
    payload: SongUpdate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> SongResponse:
    """曲を更新する。"""
    song = update_song(
        db=db,
        user_id=current_user.user_id,
        song_id=song_id,
        payload=payload,
    )
    if song is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="指定された曲が見つかりません。",
        )
    return song


@router.delete("/{song_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_song(
    song_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> Response:
    """曲を削除する（紐づくステップの song_id は NULL に設定される）。"""
    deleted = delete_song(db=db, user_id=current_user.user_id, song_id=song_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="指定された曲が見つかりません。",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
