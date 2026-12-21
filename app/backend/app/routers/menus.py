"""練習メニュー（M1〜M10）CRUD API ルーター。"""

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.auth import AuthenticatedUser, get_current_user
from app.database import iter_db_session
from app.menus import (
    InvalidSongReferenceError,
    create_menu,
    delete_menu,
    duplicate_menu,
    get_menu_detail,
    list_menus,
    update_menu,
)
from app.schemas import (
    MenuCreate,
    MenuDetailResponse,
    MenuListResponse,
    MenuUpdate,
)

router = APIRouter(prefix="/api/menus", tags=["menus"])


def _get_db(request: Request):
    yield from iter_db_session(request.app.state.session_factory)


@router.get("", response_model=MenuListResponse)
def get_menus(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> MenuListResponse:
    """ログインユーザーの練習メニュー一覧サマリー（更新日時降順）を返す。"""
    return MenuListResponse(menus=list_menus(db=db, user_id=current_user.user_id))


@router.get("/{menu_id}", response_model=MenuDetailResponse)
def get_menu(
    menu_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> MenuDetailResponse:
    """練習メニュー詳細（steps を sort_order 昇順で含む）を返す。"""
    menu = get_menu_detail(db=db, user_id=current_user.user_id, menu_id=menu_id)
    if menu is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="指定された練習メニューが見つかりません。",
        )
    return menu


@router.post(
    "",
    response_model=MenuDetailResponse,
    status_code=status.HTTP_201_CREATED,
)
def post_menu(
    payload: MenuCreate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> MenuDetailResponse:
    """練習メニューを作成する。"""
    try:
        return create_menu(db=db, user_id=current_user.user_id, payload=payload)
    except InvalidSongReferenceError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


@router.put("/{menu_id}", response_model=MenuDetailResponse)
def put_menu(
    menu_id: str,
    payload: MenuUpdate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> MenuDetailResponse:
    """練習メニュー名・全ステップを一括更新する。"""
    try:
        menu = update_menu(
            db=db,
            user_id=current_user.user_id,
            menu_id=menu_id,
            payload=payload,
        )
    except InvalidSongReferenceError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    if menu is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="指定された練習メニューが見つかりません。",
        )
    return menu


@router.post(
    "/{menu_id}/duplicate",
    response_model=MenuDetailResponse,
    status_code=status.HTTP_201_CREATED,
)
def post_duplicate_menu(
    menu_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> MenuDetailResponse:
    """練習メニューと全ステップを複製する。"""
    menu = duplicate_menu(db=db, user_id=current_user.user_id, menu_id=menu_id)
    if menu is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="指定された練習メニューが見つかりません。",
        )
    return menu


@router.delete("/{menu_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_menu(
    menu_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(_get_db),
) -> Response:
    """練習メニューを削除する（ステップはカスケード削除される）。"""
    deleted = delete_menu(db=db, user_id=current_user.user_id, menu_id=menu_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="指定された練習メニューが見つかりません。",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
