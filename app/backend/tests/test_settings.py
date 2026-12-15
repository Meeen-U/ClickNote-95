"""ユーザー設定取得・更新 API（GET / PUT /api/settings）のテスト。"""

from fastapi.testclient import TestClient

from app.models import UserSettings
from tests.conftest import TEST_PASSWORD


def _login(client: TestClient) -> None:
    res = client.post("/api/auth/login", json={"password": TEST_PASSWORD})
    assert res.status_code == 200


def test_settings_endpoints_require_authentication(client: TestClient) -> None:
    """未認証時は GET / PUT /api/settings ともに 401 を返すこと。"""
    res_get = client.get("/api/settings")
    assert res_get.status_code == 401

    res_put = client.put(
        "/api/settings",
        json={
            "click_sound": "electronic",
            "click_volume": 80,
            "drum_volume": 80,
            "count_in_bars": 0,
        },
    )
    assert res_put.status_code == 401


def test_get_settings_returns_defaults_without_creating_row(client: TestClient) -> None:
    """未保存時の GET /api/settings は DB レコードを作らずデフォルト値を返すこと。"""
    _login(client)

    res = client.get("/api/settings")
    assert res.status_code == 200
    assert res.json() == {
        "click_sound": "electronic",
        "click_volume": 80,
        "drum_volume": 80,
        "count_in_bars": 0,
    }

    # DB に自動作成されていないことを確認
    with client.app.state.session_factory() as db:
        assert db.get(UserSettings, "owner") is None


def test_put_settings_creates_persists_and_updates(client: TestClient) -> None:
    """初回保存・再取得での永続化・上書き更新が正しく動作すること。"""
    _login(client)

    # 初回保存（woodblock / 音量境界値 / カウントイン2小節）
    first_payload = {
        "click_sound": "woodblock",
        "click_volume": 100,
        "drum_volume": 0,
        "count_in_bars": 2,
    }
    res_put1 = client.put("/api/settings", json=first_payload)
    assert res_put1.status_code == 200
    assert res_put1.json() == first_payload

    # 再取得しても保存値が返ること
    res_get1 = client.get("/api/settings")
    assert res_get1.status_code == 200
    assert res_get1.json() == first_payload

    # 上書き更新（hihat / カウントイン4小節）
    second_payload = {
        "click_sound": "hihat",
        "click_volume": 55,
        "drum_volume": 65,
        "count_in_bars": 4,
    }
    res_put2 = client.put("/api/settings", json=second_payload)
    assert res_put2.status_code == 200
    assert res_put2.json() == second_payload

    res_get2 = client.get("/api/settings")
    assert res_get2.status_code == 200
    assert res_get2.json() == second_payload

    # カウントイン 1 小節および electronic への更新も許可されること
    third_payload = {
        "click_sound": "electronic",
        "click_volume": 0,
        "drum_volume": 100,
        "count_in_bars": 1,
    }
    res_put3 = client.put("/api/settings", json=third_payload)
    assert res_put3.status_code == 200
    assert res_put3.json() == third_payload


def test_put_settings_validation_errors(client: TestClient) -> None:
    """不正な click_sound / volume / count_in_bars は 422 を返すこと。"""
    _login(client)

    base = {
        "click_sound": "electronic",
        "click_volume": 80,
        "drum_volume": 80,
        "count_in_bars": 0,
    }
    invalid_cases = [
        {**base, "click_sound": "sine"},
        {**base, "click_sound": ""},
        {**base, "click_volume": -1},
        {**base, "click_volume": 101},
        {**base, "drum_volume": -1},
        {**base, "drum_volume": 101},
        {**base, "count_in_bars": -1},
        {**base, "count_in_bars": 3},
        {**base, "count_in_bars": 8},
    ]
    for payload in invalid_cases:
        res = client.put("/api/settings", json=payload)
        assert res.status_code == 422, f"payload={payload} expected 422, got {res.status_code}"


def test_settings_scopes_to_current_user(client: TestClient) -> None:
    """設定 API が user_id 単位で分離され、別ユーザーの設定に影響しないこと。"""
    _login(client)

    with client.app.state.session_factory() as db:
        db.add(
            UserSettings(
                user_id="other-user",
                click_sound="hihat",
                click_volume=25,
                drum_volume=35,
                count_in_bars=4,
            )
        )
        db.commit()

    # owner は未保存のためデフォルト値が返ること
    res_get = client.get("/api/settings")
    assert res_get.status_code == 200
    assert res_get.json() == {
        "click_sound": "electronic",
        "click_volume": 80,
        "drum_volume": 80,
        "count_in_bars": 0,
    }

    # owner が保存しても other-user のレコードは変わらないこと
    owner_payload = {
        "click_sound": "woodblock",
        "click_volume": 70,
        "drum_volume": 60,
        "count_in_bars": 2,
    }
    res_put = client.put("/api/settings", json=owner_payload)
    assert res_put.status_code == 200
    assert res_put.json() == owner_payload

    with client.app.state.session_factory() as db:
        other = db.get(UserSettings, "other-user")
        assert other is not None
        assert other.click_sound == "hihat"
        assert other.click_volume == 25
        assert other.drum_volume == 35
        assert other.count_in_bars == 4
