"""個人用ログイン保護（認証API・Cookie・自動延長・レート制限）のテスト。"""

from fastapi.testclient import TestClient

from app.auth import LoginRateLimiter, create_session_token, verify_session_token
from app.config import Settings
from app.database import create_db_engine
from app.main import create_app
from tests.conftest import TEST_PASSWORD


def test_auth_me_requires_login(client: TestClient) -> None:
    response = client.get("/api/auth/me")
    assert response.status_code == 401


def test_login_sets_httponly_cookie_and_allows_me(client: TestClient) -> None:
    login_res = client.post("/api/auth/login", json={"password": TEST_PASSWORD})
    assert login_res.status_code == 200
    assert login_res.json() == {"authenticated": True, "user_id": "owner"}

    set_cookie = login_res.headers.get("set-cookie", "")
    assert "cn95_session=" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "SameSite=lax" in set_cookie or "SameSite=Lax" in set_cookie
    assert "Max-Age=5184000" in set_cookie  # 60日

    me_res = client.get("/api/auth/me")
    assert me_res.status_code == 200
    assert me_res.json() == {"authenticated": True, "user_id": "owner"}
    # スライディング有効期限（利用ごとに自動延長）
    assert "cn95_session=" in me_res.headers.get("set-cookie", "")


def test_logout_clears_session_cookie(client: TestClient) -> None:
    assert client.post("/api/auth/login", json={"password": TEST_PASSWORD}).status_code == 200
    assert client.get("/api/auth/me").status_code == 200

    logout_res = client.post("/api/auth/logout")
    assert logout_res.status_code == 200
    assert logout_res.json() == {"authenticated": False, "user_id": None}

    assert client.get("/api/auth/me").status_code == 401


def test_tampered_cookie_is_rejected(client: TestClient) -> None:
    client.cookies.set("cn95_session", "invalid.tampered.token")
    response = client.get("/api/auth/me")
    assert response.status_code == 401


def test_wrong_password_triggers_rate_limit(client: TestClient) -> None:
    # test_settings.login_max_attempts == 3
    res1 = client.post("/api/auth/login", json={"password": "wrong-1"})
    res2 = client.post("/api/auth/login", json={"password": "wrong-2"})
    res3 = client.post("/api/auth/login", json={"password": "wrong-3"})

    assert res1.status_code == 401
    assert res2.status_code == 401
    assert res3.status_code == 429
    assert int(res3.headers["retry-after"]) > 0

    # ロック中は正しいパスワードでも 429 で拒否される
    res4 = client.post("/api/auth/login", json={"password": TEST_PASSWORD})
    assert res4.status_code == 429


def test_rate_limiter_unlocks_after_lockout_window() -> None:
    limiter = LoginRateLimiter(max_attempts=2, lockout_seconds=60)
    assert limiter.record_failure("127.0.0.1", now=100.0) == 0
    assert limiter.record_failure("127.0.0.1", now=101.0) == 60
    assert limiter.get_retry_after("127.0.0.1", now=130.0) == 31
    assert limiter.get_retry_after("127.0.0.1", now=161.0) == 0


def test_login_returns_503_when_password_hash_not_configured(
    test_settings: Settings,
) -> None:
    unconfigured = test_settings.model_copy(update={"auth_password_hash": ""})
    engine = create_db_engine(unconfigured.database_url)
    app = create_app(settings=unconfigured, engine=engine)
    with TestClient(app) as unconfigured_client:
        res = unconfigured_client.post("/api/auth/login", json={"password": TEST_PASSWORD})
        assert res.status_code == 503
    engine.dispose()


def test_session_token_roundtrip_and_tamper_detection(test_settings: Settings) -> None:
    token = create_session_token("owner", test_settings)
    assert verify_session_token(token, test_settings) == "owner"
    assert verify_session_token(token + "x", test_settings) is None
