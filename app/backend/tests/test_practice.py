"""練習時間の記録・集計・連続日数算出 API のテスト。"""

from datetime import date, datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.models import PracticeRecord
from app.practice import (
    JST,
    STREAK_THRESHOLD_SEC,
    calculate_streaks,
    resolve_practiced_date,
)
from tests.conftest import TEST_PASSWORD


def _login(client: TestClient) -> None:
    res = client.post("/api/auth/login", json={"password": TEST_PASSWORD})
    assert res.status_code == 200


def test_resolve_practiced_date_jst_4am_boundary() -> None:
    # JST 03:59:59 -> 前日扱い
    before_reset_jst = datetime(2026, 12, 13, 3, 59, 59, tzinfo=JST)
    assert resolve_practiced_date(before_reset_jst) == date(2026, 12, 12)

    # JST 04:00:00 -> 当日扱い
    at_reset_jst = datetime(2026, 12, 13, 4, 0, 0, tzinfo=JST)
    assert resolve_practiced_date(at_reset_jst) == date(2026, 12, 13)

    # UTC 18:59:59 (= JST 03:59:59) -> 前日扱い
    before_reset_utc = datetime(2026, 12, 12, 18, 59, 59, tzinfo=timezone.utc)
    assert resolve_practiced_date(before_reset_utc) == date(2026, 12, 12)

    # UTC 19:00:00 (= JST 04:00:00) -> 当日扱い
    at_reset_utc = datetime(2026, 12, 12, 19, 0, 0, tzinfo=timezone.utc)
    assert resolve_practiced_date(at_reset_utc) == date(2026, 12, 13)

    # naive datetime は UTC として扱う
    naive_before = datetime(2026, 12, 12, 18, 59, 59)
    naive_at = datetime(2026, 12, 12, 19, 0, 0)
    assert resolve_practiced_date(naive_before) == date(2026, 12, 12)
    assert resolve_practiced_date(naive_at) == date(2026, 12, 13)


def test_calculate_streaks_threshold_boundary() -> None:
    today = date(2026, 12, 13)

    # 299秒は未達成
    assert calculate_streaks({today: 299}, today_date=today) == (0, 0)
    # 300秒は達成
    assert calculate_streaks({today: 300}, today_date=today) == (1, 1)


def test_calculate_streaks_yesterday_kept_gap_reset_and_longest() -> None:
    today = date(2026, 12, 13)

    # 昨日達成 + 今日未達成（299秒）-> 昨日までの連続日数を維持
    daily_keep = {
        date(2026, 12, 10): 300,
        date(2026, 12, 11): 450,
        date(2026, 12, 12): 300,
        date(2026, 12, 13): 299,
    }
    assert calculate_streaks(daily_keep, today_date=today) == (3, 3)

    # 昨日も未達成（1日空き）-> current は 0 にリセット、longest は過去最大を維持
    daily_reset = {
        date(2026, 12, 8): 300,
        date(2026, 12, 9): 600,
        date(2026, 12, 10): 300,
        date(2026, 12, 11): 300,
        date(2026, 12, 12): 120,
        date(2026, 12, 13): 60,
    }
    assert calculate_streaks(daily_reset, today_date=today) == (0, 4)

    # 過去に4日連続 -> 1日空き -> 昨日・今日2日連続 -> current=2, longest=4
    daily_mixed = {
        date(2026, 12, 7): 300,
        date(2026, 12, 8): 300,
        date(2026, 12, 9): 300,
        date(2026, 12, 10): 300,
        date(2026, 12, 12): 300,
        date(2026, 12, 13): 300,
    }
    assert calculate_streaks(daily_mixed, today_date=today) == (2, 4)


def test_practice_endpoints_require_authentication(client: TestClient) -> None:
    res_post = client.post(
        "/api/practice/records",
        json={"client_session_id": "unauth-1", "duration_sec": 60},
    )
    assert res_post.status_code == 401

    res_get = client.get("/api/practice/summary")
    assert res_get.status_code == 401


def test_post_practice_record_create_and_idempotency(client: TestClient) -> None:
    _login(client)

    payload = {
        "client_session_id": "sess-001",
        "duration_sec": 180,
        "source_type": "FREE",
    }
    res1 = client.post("/api/practice/records", json=payload)
    assert res1.status_code == 201
    body1 = res1.json()
    assert body1["duplicate"] is False
    assert body1["record"]["client_session_id"] == "sess-001"
    assert body1["record"]["duration_sec"] == 180
    assert body1["record"]["source_type"] == "FREE"
    assert body1["record"]["completed"] is True
    assert body1["record"]["has_skip"] is False
    assert body1["summary"]["today_duration_sec"] == 180
    assert body1["summary"]["total_duration_sec"] == 180
    assert body1["summary"]["current_streak_days"] == 0
    assert body1["summary"]["streak_threshold_sec"] == STREAK_THRESHOLD_SEC

    # 同一 client_session_id を再送しても二重計上されない（200, duplicate=True）
    res_dup = client.post("/api/practice/records", json=payload)
    assert res_dup.status_code == 200
    body_dup = res_dup.json()
    assert body_dup["duplicate"] is True
    assert body_dup["record"]["record_id"] == body1["record"]["record_id"]
    assert body_dup["summary"]["today_duration_sec"] == 180
    assert body_dup["summary"]["total_duration_sec"] == 180

    # 別セッションで 120 秒追加 -> 合計 300 秒で達成日となり streak=1
    res2 = client.post(
        "/api/practice/records",
        json={
            "client_session_id": "sess-002",
            "duration_sec": 120,
            "source_type": "MENU_RUN",
            "menu_id": "menu-1",
            "step_id": "step-1",
            "completed": False,
            "has_skip": True,
        },
    )
    assert res2.status_code == 201
    body2 = res2.json()
    assert body2["duplicate"] is False
    assert body2["record"]["source_type"] == "MENU_RUN"
    assert body2["record"]["completed"] is False
    assert body2["record"]["has_skip"] is True
    assert body2["summary"]["today_duration_sec"] == 300
    assert body2["summary"]["total_duration_sec"] == 300
    assert body2["summary"]["current_streak_days"] == 1
    assert body2["summary"]["longest_streak_days"] == 1


def test_post_practice_record_validation_errors(client: TestClient) -> None:
    _login(client)

    # 0秒は 422
    res_zero = client.post(
        "/api/practice/records",
        json={"client_session_id": "val-0", "duration_sec": 0},
    )
    assert res_zero.status_code == 422

    # 負の秒数は 422
    res_neg = client.post(
        "/api/practice/records",
        json={"client_session_id": "val-neg", "duration_sec": -5},
    )
    assert res_neg.status_code == 422

    # 空の client_session_id は 422
    res_empty_id = client.post(
        "/api/practice/records",
        json={"client_session_id": "", "duration_sec": 10},
    )
    assert res_empty_id.status_code == 422

    # 不正な source_type は 422
    res_bad_source = client.post(
        "/api/practice/records",
        json={"client_session_id": "val-src", "duration_sec": 10, "source_type": "INVALID"},
    )
    assert res_bad_source.status_code == 422


def test_post_practice_record_recorded_at_boundary(client: TestClient) -> None:
    _login(client)

    # JST 03:59 -> 前日
    res_before = client.post(
        "/api/practice/records",
        json={
            "client_session_id": "boundary-before",
            "duration_sec": 60,
            "recorded_at": "2026-12-13T03:59:00+09:00",
        },
    )
    assert res_before.status_code == 201
    assert res_before.json()["record"]["practiced_date"] == "2026-12-12"

    # JST 04:00 -> 当日
    res_at = client.post(
        "/api/practice/records",
        json={
            "client_session_id": "boundary-at",
            "duration_sec": 60,
            "recorded_at": "2026-12-13T04:00:00+09:00",
        },
    )
    assert res_at.status_code == 201
    assert res_at.json()["record"]["practiced_date"] == "2026-12-13"


def test_get_practice_summary_scopes_to_current_user(client: TestClient) -> None:
    _login(client)

    today = resolve_practiced_date()
    yesterday = today - timedelta(days=1)
    two_days_ago = today - timedelta(days=2)

    # DB に owner（昨日・一昨日達成）と別ユーザー（今日 999 秒）のレコードを投入
    with client.app.state.session_factory() as db:
        db.add_all(
            [
                PracticeRecord(
                    user_id="owner",
                    client_session_id="owner-d2",
                    practiced_date=two_days_ago,
                    duration_sec=300,
                ),
                PracticeRecord(
                    user_id="owner",
                    client_session_id="owner-d1",
                    practiced_date=yesterday,
                    duration_sec=420,
                ),
                PracticeRecord(
                    user_id="other-user",
                    client_session_id="other-today",
                    practiced_date=today,
                    duration_sec=999,
                ),
            ]
        )
        db.commit()

    res = client.get("/api/practice/summary")
    assert res.status_code == 200
    assert res.json() == {
        "today_date": today.isoformat(),
        "today_duration_sec": 0,
        "current_streak_days": 2,
        "longest_streak_days": 2,
        "total_duration_sec": 720,
        "streak_threshold_sec": 300,
    }


def test_post_practice_record_utc_z_recorded_at_boundary(client: TestClient) -> None:
    """フロントエンドの Date.toISOString()（UTC 'Z' 形式）で JST 朝4:00 境界が正しく判定されること。"""
    _login(client)

    # UTC 18:59:59Z (= JST 03:59:59) -> 前日
    res_before = client.post(
        "/api/practice/records",
        json={
            "client_session_id": "utc-z-before",
            "duration_sec": 30,
            "recorded_at": "2026-12-12T18:59:59.000Z",
        },
    )
    assert res_before.status_code == 201
    assert res_before.json()["record"]["practiced_date"] == "2026-12-12"

    # UTC 19:00:00Z (= JST 04:00:00) -> 当日
    res_at = client.post(
        "/api/practice/records",
        json={
            "client_session_id": "utc-z-at",
            "duration_sec": 30,
            "recorded_at": "2026-12-12T19:00:00.000Z",
        },
    )
    assert res_at.status_code == 201
    assert res_at.json()["record"]["practiced_date"] == "2026-12-13"


def test_post_practice_record_other_user_session_id_returns_409(client: TestClient) -> None:
    """別ユーザーが既に使用している client_session_id を送った場合は 409 Conflict を返すこと。"""
    _login(client)

    with client.app.state.session_factory() as db:
        db.add(
            PracticeRecord(
                user_id="other-user",
                client_session_id="shared-session-id",
                practiced_date=date(2026, 12, 13),
                duration_sec=120,
            )
        )
        db.commit()

    res = client.post(
        "/api/practice/records",
        json={"client_session_id": "shared-session-id", "duration_sec": 60},
    )
    assert res.status_code == 409


def test_post_practice_record_idempotency_preserves_original_duration(client: TestClient) -> None:
    """同一 client_session_id を異なる秒数で再送しても既存レコードが保持され二重計上されないこと。"""
    _login(client)

    res1 = client.post(
        "/api/practice/records",
        json={"client_session_id": "idem-preserve", "duration_sec": 100},
    )
    assert res1.status_code == 201

    res2 = client.post(
        "/api/practice/records",
        json={"client_session_id": "idem-preserve", "duration_sec": 999},
    )
    assert res2.status_code == 200
    body2 = res2.json()
    assert body2["duplicate"] is True
    assert body2["record"]["duration_sec"] == 100
    assert body2["summary"]["today_duration_sec"] == 100
    assert body2["summary"]["total_duration_sec"] == 100
