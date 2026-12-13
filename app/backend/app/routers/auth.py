"""個人用ログイン・ログアウト・セッション確認 API ルーター。"""

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from app.auth import (
    AuthenticatedUser,
    LoginRateLimiter,
    clear_session_cookie,
    create_session_token,
    get_client_key,
    get_current_user,
    set_session_cookie,
    verify_password,
)
from app.config import Settings
from app.schemas import AuthStatusResponse, LoginRequest

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/login", response_model=AuthStatusResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
) -> AuthStatusResponse:
    """単一ユーザー固定パスフレーズを検証し、署名付きセッション Cookie を発行する。"""
    settings: Settings = request.app.state.settings
    rate_limiter: LoginRateLimiter = request.app.state.rate_limiter
    client_key = get_client_key(request)

    retry_after = rate_limiter.get_retry_after(client_key)
    if retry_after > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"試行回数が上限を超えました。{retry_after}秒後に再試行してください。",
            headers={"Retry-After": str(retry_after)},
        )

    if not settings.auth_password_hash:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="サーバー側の認証設定（AUTH_PASSWORD_HASH）が未設定です。",
        )

    if not verify_password(payload.password, settings.auth_password_hash):
        lockout_sec = rate_limiter.record_failure(client_key)
        if lockout_sec > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"試行回数が上限を超えました。{lockout_sec}秒後に再試行してください。",
                headers={"Retry-After": str(lockout_sec)},
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="パスワードが正しくありません。",
        )

    rate_limiter.record_success(client_key)
    token = create_session_token(settings.owner_user_id, settings)
    set_session_cookie(response, token, settings)
    return AuthStatusResponse(authenticated=True, user_id=settings.owner_user_id)


@router.post("/logout", response_model=AuthStatusResponse)
def logout(request: Request, response: Response) -> AuthStatusResponse:
    """セッション Cookie を削除してログアウトする。"""
    settings: Settings = request.app.state.settings
    clear_session_cookie(response, settings)
    return AuthStatusResponse(authenticated=False, user_id=None)


@router.get("/me", response_model=AuthStatusResponse)
def auth_me(
    current_user: AuthenticatedUser = Depends(get_current_user),
) -> AuthStatusResponse:
    """現在のログイン状態を返す（未ログイン時は 401）。"""
    return AuthStatusResponse(authenticated=True, user_id=current_user.user_id)
