"""pytest 共通フィクスチャ。"""

from collections.abc import Generator
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.auth import hash_password
from app.config import Settings
from app.database import create_db_engine
from app.main import create_app

TEST_PASSWORD = "bass-practice-95-secret"
FRONTEND_DIR = Path(__file__).resolve().parents[2] / "frontend"


@pytest.fixture
def test_settings() -> Settings:
    return Settings(
        app_env="test",
        database_url="sqlite:///:memory:",
        auth_password_hash=hash_password(TEST_PASSWORD),
        owner_user_id="owner",
        session_secret="test-session-secret-key-for-pytest",
        session_cookie_name="cn95_session",
        session_max_age_days=60,
        cookie_secure=False,
        login_max_attempts=3,
        login_lockout_seconds=120,
        frontend_dir=FRONTEND_DIR,
    )


@pytest.fixture
def client(test_settings: Settings) -> Generator[TestClient, None, None]:
    engine = create_db_engine(test_settings.database_url)
    app = create_app(settings=test_settings, engine=engine)
    with TestClient(app) as test_client:
        yield test_client
    engine.dispose()
