"""個人用ログイン保護（パスワードハッシュ検証・署名付きCookie・レート制限・認証依存関数）。"""

from dataclasses import dataclass
import math
import time

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import HTTPException, Request, Response, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from app.config import Settings

SESSION_SALT = "cn95-session-v1"
_password_hasher = PasswordHasher()


@dataclass(frozen=True)
class AuthenticatedUser:
    """認証済みユーザー情報（将来のマルチユーザー化を見据えた共通型）。"""

    user_id: str


def hash_password(plain_password: str) -> str:
    """平文パスフレーズから Argon2 ハッシュを生成する。"""
    return _password_hasher.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    """平文パスフレーズと Argon2 ハッシュを照合する。"""
    if not plain_password or not password_hash:
        return False
    try:
        return _password_hasher.verify(password_hash, plain_password)
    except (VerifyMismatchError, InvalidHashError, VerificationError):
        return False


def create_session_token(user_id: str, settings: Settings) -> str:
    """署名付きセッショントークンを発行する。"""
    serializer = URLSafeTimedSerializer(settings.session_secret, salt=SESSION_SALT)
    return serializer.dumps({"uid": user_id})


def verify_session_token(token: str, settings: Settings) -> str | None:
    """署名付きセッショントークンを検証し、有効なら user_id を返す。"""
    if not token:
        return None
    serializer = URLSafeTimedSerializer(settings.session_secret, salt=SESSION_SALT)
    try:
        payload = serializer.loads(token, max_age=settings.session_max_age_seconds)
    except (SignatureExpired, BadSignature):
        return None
    uid = payload.get("uid") if isinstance(payload, dict) else None
    return uid if isinstance(uid, str) and uid else None


def set_session_cookie(response: Response, token: str, settings: Settings) -> None:
    """セッション Cookie を HttpOnly / SameSite=Lax で設定する。"""
    response.set_cookie(
        key=settings.session_cookie_name,
        value=token,
        max_age=settings.session_max_age_seconds,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    """セッション Cookie を削除する。"""
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )


class LoginRateLimiter:
    """ログイン連続失敗に対するインメモリ簡易レート制限。"""

    def __init__(self, max_attempts: int = 5, lockout_seconds: int = 300) -> None:
        self._max_attempts = max_attempts
        self._lockout_seconds = lockout_seconds
        self._attempts: dict[str, int] = {}
        self._locked_until: dict[str, float] = {}

    def get_retry_after(self, client_key: str, now: float | None = None) -> int:
        """ロック中であれば残り秒数（切り上げ）を返し、ロック外なら 0 を返す。"""
        current = time.monotonic() if now is None else now
        until = self._locked_until.get(client_key)
        if until is None:
            return 0
        if current >= until:
            self._locked_until.pop(client_key, None)
            self._attempts.pop(client_key, None)
            return 0
        return max(1, math.ceil(until - current))

    def record_failure(self, client_key: str, now: float | None = None) -> int:
        """失敗回数を加算し、上限到達時にロックして残り秒数を返す。"""
        current = time.monotonic() if now is None else now
        # 既に期限切れのロックが残っていればリセット
        if client_key in self._locked_until and current >= self._locked_until[client_key]:
            self._locked_until.pop(client_key, None)
            self._attempts.pop(client_key, None)

        count = self._attempts.get(client_key, 0) + 1
        self._attempts[client_key] = count
        if count >= self._max_attempts:
            self._locked_until[client_key] = current + self._lockout_seconds
            return self._lockout_seconds
        return 0

    def record_success(self, client_key: str) -> None:
        """ログイン成功時に失敗履歴をクリアする。"""
        self._attempts.pop(client_key, None)
        self._locked_until.pop(client_key, None)


def get_client_key(request: Request) -> str:
    """レート制限用のクライアント識別キーを取得する。"""
    forwarded_for = request.headers.get("x-forwarded-for")
    if forwarded_for:
        first_ip = forwarded_for.split(",")[0].strip()
        if first_ip:
            return first_ip
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def get_current_user(request: Request, response: Response) -> AuthenticatedUser:
    """全保護 API で共通利用する認証依存関数（有効セッションは自動延長）。"""
    settings: Settings = request.app.state.settings
    token = request.cookies.get(settings.session_cookie_name)
    user_id = verify_session_token(token or "", settings)
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="認証が必要です",
        )

    # 利用ごとにセッション有効期限を自動延長（スライディングセッション）
    refreshed_token = create_session_token(user_id, settings)
    set_session_cookie(response, refreshed_token, settings)
    return AuthenticatedUser(user_id=user_id)
