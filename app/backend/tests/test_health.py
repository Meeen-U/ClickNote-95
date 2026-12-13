"""ヘルスチェック・DB URL正規化・同一オリジン静的配信のテスト。"""

from fastapi.testclient import TestClient

from app.database import normalize_database_url
from app.models import PracticeRecord


def test_health_check_returns_ok(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok"}


def test_health_check_returns_503_when_db_unavailable(
    client: TestClient, monkeypatch
) -> None:
    from app.routers import health as health_router

    monkeypatch.setattr(health_router, "check_db_connection", lambda _db: False)
    response = client.get("/health")
    assert response.status_code == 503
    assert response.json() == {"status": "error", "database": "unavailable"}


def test_frontend_static_root_is_served_on_same_origin(client: TestClient) -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]
    assert "ClickNote 95" in response.text


def test_normalize_database_url_for_postgres() -> None:
    assert (
        normalize_database_url("postgres://u:p@host:5432/db")
        == "postgresql+psycopg://u:p@host:5432/db"
    )
    assert (
        normalize_database_url("postgresql://u:p@host:5432/db?sslmode=require")
        == "postgresql+psycopg://u:p@host:5432/db?sslmode=require"
    )
    assert (
        normalize_database_url("postgresql+psycopg://u:p@host:5432/db")
        == "postgresql+psycopg://u:p@host:5432/db"
    )
    assert normalize_database_url("sqlite:///:memory:") == "sqlite:///:memory:"


def test_practice_record_schema_has_user_id_and_unique_client_session_id() -> None:
    columns = PracticeRecord.__table__.columns
    assert "user_id" in columns
    assert columns["user_id"].nullable is False
    assert "client_session_id" in columns
    assert columns["client_session_id"].unique is True
