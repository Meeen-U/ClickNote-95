"""環境変数からアプリケーション設定を読み込むモジュール。"""

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


DEFAULT_FRONTEND_DIR = Path(__file__).resolve().parents[2] / "frontend"


class Settings(BaseSettings):
    """ClickNote 95 バックエンド設定。"""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = Field(default="development")
    database_url: str = Field(
        default="postgresql://postgres:postgres@localhost:5432/clicknote95"
    )
    auth_password_hash: str = Field(default="")
    owner_user_id: str = Field(default="owner")
    session_secret: str = Field(default="dev-only-change-session-secret")
    session_cookie_name: str = Field(default="cn95_session")
    session_max_age_days: int = Field(default=60, ge=1, le=365)
    cookie_secure: bool = Field(default=False)
    login_max_attempts: int = Field(default=5, ge=1, le=100)
    login_lockout_seconds: int = Field(default=300, ge=1, le=86400)
    frontend_dir: Path = Field(default=DEFAULT_FRONTEND_DIR)

    @property
    def session_max_age_seconds(self) -> int:
        return self.session_max_age_days * 86400


@lru_cache
def get_settings() -> Settings:
    return Settings()
