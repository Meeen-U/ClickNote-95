"""曲リスト API（/api/songs）のテスト。"""

from fastapi.testclient import TestClient

from app.models import Song
from tests.conftest import TEST_PASSWORD


def _login(client: TestClient) -> None:
    res = client.post("/api/auth/login", json={"password": TEST_PASSWORD})
    assert res.status_code == 200


def test_songs_endpoints_require_authentication(client: TestClient) -> None:
    """未認証時は /api/songs の全エンドポイントが 401 を返すこと。"""
    assert client.get("/api/songs").status_code == 401
    assert (
        client.post(
            "/api/songs",
            json={"title": "Test Song", "confirmed_bpm": 120},
        ).status_code
        == 401
    )
    assert (
        client.put(
            "/api/songs/some-id",
            json={"title": "Test Song", "confirmed_bpm": 120},
        ).status_code
        == 401
    )
    assert client.delete("/api/songs/some-id").status_code == 401


def test_songs_crud_and_ordering(client: TestClient) -> None:
    """曲の一覧・登録・更新・削除および更新日時降順の並び替えが動作すること。"""
    _login(client)

    # 初期状態は空
    res_empty = client.get("/api/songs")
    assert res_empty.status_code == 200
    assert res_empty.json() == {"songs": []}

    # 1曲目登録（任意項目・空白トリム確認）
    res_create1 = client.post(
        "/api/songs",
        json={
            "title": "  丸ノ内サディスティック  ",
            "confirmed_bpm": 100,
            "musical_key": "   ",
            "youtube_video_id": "",
        },
    )
    assert res_create1.status_code == 201
    song1 = res_create1.json()
    assert song1["title"] == "丸ノ内サディスティック"
    assert song1["confirmed_bpm"] == 100
    assert song1["musical_key"] is None
    assert song1["youtube_video_id"] is None
    assert song1["beat_offset_ms"] == 0
    assert song1["song_id"]
    assert song1["created_at"]
    assert song1["updated_at"]

    # 2曲目登録（全項目指定）
    res_create2 = client.post(
        "/api/songs",
        json={
            "title": "群青日和",
            "confirmed_bpm": 138,
            "musical_key": "ドロップD",
            "youtube_video_id": "dQw4w9WgXcQ",
            "beat_offset_ms": -120,
        },
    )
    assert res_create2.status_code == 201
    song2 = res_create2.json()
    assert song2["musical_key"] == "ドロップD"
    assert song2["youtube_video_id"] == "dQw4w9WgXcQ"
    assert song2["beat_offset_ms"] == -120

    # 更新日時降順（song2 -> song1）
    res_list1 = client.get("/api/songs")
    assert res_list1.status_code == 200
    ids1 = [s["song_id"] for s in res_list1.json()["songs"]]
    assert ids1 == [song2["song_id"], song1["song_id"]]

    # 1曲目を更新（updated_at が最新になり先頭に来る）
    res_update = client.put(
        f"/api/songs/{song1['song_id']}",
        json={
            "title": "丸ノ内サディスティック (Live)",
            "confirmed_bpm": 102,
            "musical_key": "Ebm",
            "youtube_video_id": "abc12345678",
            "beat_offset_ms": 250,
        },
    )
    assert res_update.status_code == 200
    updated = res_update.json()
    assert updated["song_id"] == song1["song_id"]
    assert updated["title"] == "丸ノ内サディスティック (Live)"
    assert updated["confirmed_bpm"] == 102
    assert updated["musical_key"] == "Ebm"
    assert updated["youtube_video_id"] == "abc12345678"
    assert updated["beat_offset_ms"] == 250

    res_list2 = client.get("/api/songs")
    assert res_list2.status_code == 200
    ids2 = [s["song_id"] for s in res_list2.json()["songs"]]
    assert ids2 == [song1["song_id"], song2["song_id"]]

    # 削除
    res_delete = client.delete(f"/api/songs/{song1['song_id']}")
    assert res_delete.status_code == 204
    assert res_delete.content == b""

    res_list3 = client.get("/api/songs")
    assert res_list3.status_code == 200
    assert [s["song_id"] for s in res_list3.json()["songs"]] == [song2["song_id"]]


def test_songs_validation_and_boundaries(client: TestClient) -> None:
    """境界値は受理し、不正な title / confirmed_bpm / musical_key / youtube_video_id は 422 を返すこと。"""
    _login(client)

    # 境界値 OK
    for bpm in (20, 300):
        res = client.post(
            "/api/songs",
            json={
                "title": "あ" * 200,
                "confirmed_bpm": bpm,
                "musical_key": "C" * 64,
                "youtube_video_id": "v" * 64,
            },
        )
        assert res.status_code == 201

    invalid_payloads = [
        {"title": "", "confirmed_bpm": 120},
        {"title": "   ", "confirmed_bpm": 120},
        {"title": "a" * 201, "confirmed_bpm": 120},
        {"title": "OK", "confirmed_bpm": 19},
        {"title": "OK", "confirmed_bpm": 301},
        {"title": "OK", "confirmed_bpm": 120, "musical_key": "k" * 65},
        {"title": "OK", "confirmed_bpm": 120, "youtube_video_id": "y" * 65},
        {"title": "OK", "confirmed_bpm": 120, "beat_offset_ms": -60001},
        {"title": "OK", "confirmed_bpm": 120, "beat_offset_ms": 60001},
    ]
    for payload in invalid_payloads:
        res = client.post("/api/songs", json=payload)
        assert res.status_code == 422, f"payload={payload} got {res.status_code}"

    # beat_offset_ms 境界値は受理
    for offset in (-60000, 60000):
        res_ok = client.post(
            "/api/songs",
            json={"title": "offset境界", "confirmed_bpm": 120, "beat_offset_ms": offset},
        )
        assert res_ok.status_code == 201


def test_put_song_preserves_omitted_optional_fields_and_clears_explicit_null(
    client: TestClient,
) -> None:
    """PUT 時に省略された将来項目は既存値を維持し、明示 null はクリアされること。"""
    _login(client)

    created = client.post(
        "/api/songs",
        json={
            "title": "将来項目付き曲",
            "confirmed_bpm": 115,
            "musical_key": "Dm",
            "youtube_video_id": "yt123456789",
            "beat_offset_ms": -350,
        },
    ).json()
    song_id = created["song_id"]

    # youtube_video_id / beat_offset_ms / musical_key を省略して更新 → 既存値を維持
    res_omitted = client.put(
        f"/api/songs/{song_id}",
        json={"title": "タイトルのみ更新", "confirmed_bpm": 118},
    )
    assert res_omitted.status_code == 200
    omitted_body = res_omitted.json()
    assert omitted_body["title"] == "タイトルのみ更新"
    assert omitted_body["confirmed_bpm"] == 118
    assert omitted_body["musical_key"] == "Dm"
    assert omitted_body["youtube_video_id"] == "yt123456789"
    assert omitted_body["beat_offset_ms"] == -350

    # 明示 null を送信 → クリア
    res_cleared = client.put(
        f"/api/songs/{song_id}",
        json={
            "title": "クリア後",
            "confirmed_bpm": 118,
            "musical_key": None,
            "youtube_video_id": None,
            "beat_offset_ms": 0,
        },
    )
    assert res_cleared.status_code == 200
    cleared_body = res_cleared.json()
    assert cleared_body["musical_key"] is None
    assert cleared_body["youtube_video_id"] is None
    assert cleared_body["beat_offset_ms"] == 0


def test_songs_not_found_and_user_isolation(client: TestClient) -> None:
    """存在しない曲・他ユーザーの曲に対して 404 を返し、一覧から分離されること。"""
    _login(client)

    with client.app.state.session_factory() as db:
        other_song = Song(
            user_id="other-user",
            title="他ユーザーの曲",
            confirmed_bpm=140,
            musical_key="Am",
        )
        db.add(other_song)
        db.commit()
        db.refresh(other_song)
        other_song_id = other_song.song_id

    # owner の一覧には現れない
    res_list = client.get("/api/songs")
    assert res_list.status_code == 200
    assert res_list.json() == {"songs": []}

    # 他ユーザーの曲・存在しない曲の更新・削除は 404
    for target_id in (other_song_id, "nonexistent-song-id"):
        res_put = client.put(
            f"/api/songs/{target_id}",
            json={"title": "上書き", "confirmed_bpm": 100},
        )
        assert res_put.status_code == 404
        assert client.delete(f"/api/songs/{target_id}").status_code == 404

    # DB 上の他ユーザー曲は壊れていない
    with client.app.state.session_factory() as db:
        reloaded = db.get(Song, other_song_id)
        assert reloaded is not None
        assert reloaded.title == "他ユーザーの曲"
        assert reloaded.confirmed_bpm == 140
