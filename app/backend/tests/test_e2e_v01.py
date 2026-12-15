"""Sprint 5（v0.1 到達）同一オリジン E2E シナリオ疎通テスト。

FastAPI 同一オリジン配信上で、静的アセット配信 → ログオン → 設定取得（初期値）→
設定更新（PUT）→ 再取得永続化 → 練習記録送信（POST）→ サマリー＆月別日次集計（GET）
までの一連のフローが一気通貫で整合することを検証する。
"""

from datetime import datetime, timezone

from fastapi.testclient import TestClient

from app.practice import resolve_practiced_date
from tests.conftest import TEST_PASSWORD


def test_v01_same_origin_e2e_flow(client: TestClient) -> None:
    # 1. 同一オリジン静的配信（index.html + Sprint 5 追加アセット群）
    static_paths = [
        ("/", "text/html", "ClickNote 95"),
        ("/css/app.css", "text/css", "cn95-settings-dialog"),
        ("/js/main.js", "javascript", "initSettingsDialog"),
        ("/js/ui/records-screen.js", "javascript", "RecordsScreenController"),
        ("/js/ui/settings-dialog.js", "javascript", "SettingsDialogController"),
        ("/img/ui-settings.svg", "image/svg+xml", "<svg"),
    ]
    for path, expected_ct, expected_snippet in static_paths:
        res = client.get(path)
        assert res.status_code == 200, f"GET {path} failed with {res.status_code}"
        assert expected_ct in res.headers.get("content-type", ""), f"unexpected content-type for {path}"
        assert expected_snippet in res.text, f"missing expected snippet in {path}"

    # 2. ヘルスチェック（起動時ウォームアップ）
    health_res = client.get("/health")
    assert health_res.status_code == 200
    assert health_res.json() == {"status": "ok", "database": "ok"}

    # 3. 未ログオン状態では保護 API がすべて 401
    assert client.get("/api/settings").status_code == 401
    assert client.get("/api/practice/summary").status_code == 401
    assert client.get("/api/practice/daily", params={"year": 2026, "month": 12}).status_code == 401

    # 4. ログオン
    login_res = client.post("/api/auth/login", json={"password": TEST_PASSWORD})
    assert login_res.status_code == 200
    assert login_res.json() == {"authenticated": True, "user_id": "owner"}

    # 5. 設定取得（初回デフォルト値）
    default_settings_res = client.get("/api/settings")
    assert default_settings_res.status_code == 200
    assert default_settings_res.json() == {
        "click_sound": "electronic",
        "click_volume": 80,
        "drum_volume": 80,
        "count_in_bars": 0,
    }

    # 6. 設定更新（PUT）→ 再取得（GET）で永続化確認
    updated_payload = {
        "click_sound": "woodblock",
        "click_volume": 65,
        "drum_volume": 80,
        "count_in_bars": 2,
    }
    put_res = client.put("/api/settings", json=updated_payload)
    assert put_res.status_code == 200
    assert put_res.json() == updated_payload

    reload_settings_res = client.get("/api/settings")
    assert reload_settings_res.status_code == 200
    assert reload_settings_res.json() == updated_payload

    # 7. 練習記録送信（POST）→ サマリー＆月別日次集計（GET）への反映確認
    now_utc = datetime.now(timezone.utc)
    today_date = resolve_practiced_date(now_utc)

    rec1 = client.post(
        "/api/practice/records",
        json={
            "client_session_id": "e2e-v01-session-1",
            "duration_sec": 180,
            "recorded_at": now_utc.isoformat(),
            "source_type": "FREE",
        },
    )
    assert rec1.status_code == 201
    assert rec1.json()["summary"]["today_duration_sec"] == 180
    assert rec1.json()["summary"]["current_streak_days"] == 0

    # 2回目の練習で 5分（300秒）達成
    rec2 = client.post(
        "/api/practice/records",
        json={
            "client_session_id": "e2e-v01-session-2",
            "duration_sec": 150,
            "recorded_at": now_utc.isoformat(),
            "source_type": "FREE",
        },
    )
    assert rec2.status_code == 201
    summary_after = rec2.json()["summary"]
    assert summary_after["today_duration_sec"] == 330
    assert summary_after["total_duration_sec"] == 330
    assert summary_after["current_streak_days"] == 1
    assert summary_after["longest_streak_days"] == 1

    # サマリー GET と一致すること
    summary_res = client.get("/api/practice/summary")
    assert summary_res.status_code == 200
    assert summary_res.json() == summary_after

    # 月別日次集計 GET の該当日に 330秒・streak_qualified=True が反映されていること
    daily_res = client.get(
        "/api/practice/daily",
        params={"year": today_date.year, "month": today_date.month},
    )
    assert daily_res.status_code == 200
    daily_body = daily_res.json()
    assert daily_body["today_date"] == today_date.isoformat()
    today_entry = next(d for d in daily_body["days"] if d["date"] == today_date.isoformat())
    assert today_entry == {
        "date": today_date.isoformat(),
        "duration_sec": 330,
        "streak_qualified": True,
    }
