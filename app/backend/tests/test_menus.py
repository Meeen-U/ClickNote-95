"""練習メニュー API（/api/menus）および合計時間計算ロジックのテスト。"""

from pathlib import Path
import re
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from app.menus import (
    build_duplicated_menu_name,
    calculate_menu_total_duration_sec,
    calculate_step_single_duration_sec,
)
from app.models import PracticeMenu, PracticeStep, Song
from app.schemas import VALID_DRUM_PATTERN_IDS
from tests.conftest import TEST_PASSWORD


def _login(client: TestClient) -> None:
    res = client.post("/api/auth/login", json={"password": TEST_PASSWORD})
    assert res.status_code == 200


def _step_payload(**overrides) -> dict:
    base = {
        "song_id": None,
        "name": "基礎クリック",
        "memo": "",
        "duration_type": "TIME",
        "duration_value": 60,
        "bpm_mode": "FIXED",
        "bpm_fixed": 120,
        "bpm_start": 80,
        "bpm_end": 120,
        "bpm_step": 4,
        "bpm_interval_unit": "bars",
        "bpm_interval_value": 4,
        "time_signature": "4/4",
        "accent_beats": [1],
        "subdivision": "quarter",
        "swing_percent": 0,
        "mute_enabled": False,
        "mute_sound_bars": 2,
        "mute_silent_bars": 2,
        "drum_enabled": False,
        "drum_pattern": "8beat_1",
        "drum_volume": 80,
        "drum_fill_interval": 4,
        "drum_humanize": 0,
        "drum_click_overlay": False,
        "repeat_count": 1,
        "record_max_bpm": False,
        "record_success_count": False,
        "is_rest": False,
    }
    base.update(overrides)
    return base


def _make_step_ns(**overrides) -> SimpleNamespace:
    return SimpleNamespace(**_step_payload(**overrides))


def test_drum_pattern_ids_match_frontend_definition() -> None:
    """バックエンドの40種ドラムパターンIDがフロントエンド定義と完全一致すること。"""
    js_path = Path(__file__).resolve().parents[2] / "frontend" / "js" / "audio" / "drum-patterns.js"
    js_text = js_path.read_text(encoding="utf-8")
    pattern_ids = [
        match.group(2)
        for match in re.finditer(
            r"definePattern\(\{\s*number:\s*\d+,\s*id:\s*(['\"])(.*?)\1",
            js_text,
        )
    ]
    assert len(pattern_ids) == 40
    assert tuple(pattern_ids) == VALID_DRUM_PATTERN_IDS


def test_menus_endpoints_require_authentication(client: TestClient) -> None:
    """未認証時は /api/menus の全エンドポイントが 401 を返すこと。"""
    assert client.get("/api/menus").status_code == 401
    assert client.get("/api/menus/some-id").status_code == 401
    assert client.post("/api/menus", json={"name": "m", "steps": []}).status_code == 401
    assert client.put("/api/menus/some-id", json={"name": "m", "steps": []}).status_code == 401
    assert client.post("/api/menus/some-id/duplicate").status_code == 401
    assert client.delete("/api/menus/some-id").status_code == 401


def test_menus_crud_and_step_normalization(client: TestClient) -> None:
    """メニュー作成・一覧・詳細・一括更新（sort_order正規化）・削除が正しく動作すること。"""
    _login(client)

    # 初期状態は空（サンプルプリセットなし）
    res_empty = client.get("/api/menus")
    assert res_empty.status_code == 200
    assert res_empty.json() == {"menus": []}

    # 曲を作成して紐づける
    res_song = client.post(
        "/api/songs",
        json={"title": "テスト曲", "confirmed_bpm": 128, "musical_key": "G"},
    )
    assert res_song.status_code == 201
    song_id = res_song.json()["song_id"]

    # メニュー作成（M1〜M10 フル指定、accent_beats は重複・順不同、total_duration_sec 偽装は無視）
    step1 = _step_payload(
        name="ウォームアップ",
        memo="脱力を意識",
        duration_type="TIME",
        duration_value=90,
        accent_beats=[3, 1, 3],
        drum_enabled=True,
        drum_pattern="8shufle",
        drum_volume=65,
        drum_fill_interval=8,
        drum_humanize=15,
        drum_click_overlay=True,
        repeat_count=2,
        record_max_bpm=False,
        record_success_count=True,
    )
    step2 = _step_payload(
        song_id=song_id,
        name="曲フレーズ",
        duration_type="BARS",
        duration_value=8,
        bpm_mode="FIXED",
        bpm_fixed=120,
        time_signature="4/4",
        accent_beats=[],
        subdivision="sixteenth",
        swing_percent=50,
        mute_enabled=True,
        mute_sound_bars=3,
        mute_silent_bars=1,
        drum_enabled=True,
        drum_pattern="R'nR",
        drum_fill_interval=0,
        record_max_bpm=True,
    )
    res_create = client.post(
        "/api/menus",
        json={
            "name": "  基礎と曲練習  ",
            "total_duration_sec": 99999,
            "steps": [step1, step2],
        },
    )
    assert res_create.status_code == 201
    created = res_create.json()
    menu_id = created["menu_id"]
    assert created["name"] == "基礎と曲練習"
    # step1: 90 * 2 = 180s, step2: 8 * 4 * 60 / 120 = 16s -> 196s
    assert created["total_duration_sec"] == 196
    assert len(created["steps"]) == 2
    assert created["steps"][0]["sort_order"] == 0
    assert created["steps"][0]["accent_beats"] == [1, 3]
    assert created["steps"][0]["drum_pattern"] == "8shufle"
    assert created["steps"][0]["drum_click_overlay"] is True
    assert created["steps"][0]["record_success_count"] is True
    assert created["steps"][1]["sort_order"] == 1
    assert created["steps"][1]["song_id"] == song_id
    assert created["steps"][1]["accent_beats"] == []
    assert created["steps"][1]["drum_pattern"] == "R'nR"
    assert created["steps"][1]["mute_enabled"] is True

    # 一覧サマリー
    res_list = client.get("/api/menus")
    assert res_list.status_code == 200
    menus = res_list.json()["menus"]
    assert len(menus) == 1
    assert menus[0]["menu_id"] == menu_id
    assert menus[0]["step_count"] == 2
    assert menus[0]["total_duration_sec"] == 196

    # 詳細取得
    res_detail = client.get(f"/api/menus/{menu_id}")
    assert res_detail.status_code == 200
    assert res_detail.json() == created

    # 一括更新（ステップ差し替え・sort_order 0..n-1 正規化・合計時間再計算）
    res_update = client.put(
        f"/api/menus/{menu_id}",
        json={
            "name": "更新後メニュー",
            "steps": [
                _step_payload(name="A", duration_type="TIME", duration_value=30, sort_order=99),
                _step_payload(
                    name="休憩",
                    duration_type="TIME",
                    duration_value=15,
                    is_rest=True,
                    bpm_mode="TRAINER",
                    bpm_start=120,
                    bpm_end=80,
                ),
                _step_payload(name="B", duration_type="TIME", duration_value=45, sort_order=5),
            ],
        },
    )
    assert res_update.status_code == 200
    updated = res_update.json()
    assert updated["name"] == "更新後メニュー"
    assert updated["total_duration_sec"] == 90
    assert [(s["sort_order"], s["name"]) for s in updated["steps"]] == [
        (0, "A"),
        (1, "休憩"),
        (2, "B"),
    ]

    # DB 上の旧ステップが残っていないこと
    with client.app.state.session_factory() as db:
        db_steps = db.scalars(
            select(PracticeStep)
            .where(PracticeStep.menu_id == menu_id)
            .order_by(PracticeStep.sort_order)
        ).all()
        assert len(db_steps) == 3

    # 削除（カスケードでステップも削除）
    res_delete = client.delete(f"/api/menus/{menu_id}")
    assert res_delete.status_code == 204
    assert res_delete.content == b""
    assert client.get(f"/api/menus/{menu_id}").status_code == 404

    with client.app.state.session_factory() as db:
        assert db.get(PracticeMenu, menu_id) is None
        remaining_steps = db.scalars(
            select(PracticeStep).where(PracticeStep.menu_id == menu_id)
        ).all()
        assert remaining_steps == []


def test_menu_duplicate_and_name_truncation(client: TestClient) -> None:
    """複製で全ステップ保持・合計時間再計算・100文字切り詰めが行われること。"""
    _login(client)

    res_song = client.post(
        "/api/songs",
        json={"title": "複製対象曲", "confirmed_bpm": 110},
    )
    song_id = res_song.json()["song_id"]

    long_name = "あ" * 100
    res_create = client.post(
        "/api/menus",
        json={
            "name": long_name,
            "steps": [
                _step_payload(
                    song_id=song_id,
                    name="ステップ1",
                    duration_type="TIME",
                    duration_value=45,
                    drum_enabled=True,
                    drum_pattern="16shufle",
                    accent_beats=[1, 4],
                )
            ],
        },
    )
    assert res_create.status_code == 201
    original = res_create.json()

    res_dup = client.post(f"/api/menus/{original['menu_id']}/duplicate")
    assert res_dup.status_code == 201
    copied = res_dup.json()
    assert copied["menu_id"] != original["menu_id"]
    assert len(copied["name"]) == 100
    assert copied["name"].endswith(" (コピー)")
    assert copied["name"] == "あ" * 94 + " (コピー)"
    assert copied["total_duration_sec"] == 45
    assert len(copied["steps"]) == 1
    assert copied["steps"][0]["step_id"] != original["steps"][0]["step_id"]
    assert copied["steps"][0]["song_id"] == song_id
    assert copied["steps"][0]["drum_pattern"] == "16shufle"
    assert copied["steps"][0]["accent_beats"] == [1, 4]

    # 純粋ヘルパーでも通常名・連続複製を確認
    assert build_duplicated_menu_name("夜の練習") == "夜の練習 (コピー)"
    assert build_duplicated_menu_name("夜の練習 (コピー)") == "夜の練習 (コピー) (コピー)"


def test_deleting_song_sets_step_song_id_to_null(client: TestClient) -> None:
    """曲削除時に外部キー ON DELETE SET NULL が働き、ステップの song_id が NULL になること。"""
    _login(client)

    song_id = client.post(
        "/api/songs",
        json={"title": "削除する曲", "confirmed_bpm": 120},
    ).json()["song_id"]

    menu = client.post(
        "/api/menus",
        json={
            "name": "曲紐づけメニュー",
            "steps": [_step_payload(name="対象", song_id=song_id)],
        },
    ).json()
    menu_id = menu["menu_id"]
    assert menu["steps"][0]["song_id"] == song_id

    assert client.delete(f"/api/songs/{song_id}").status_code == 204

    detail = client.get(f"/api/menus/{menu_id}").json()
    assert detail["steps"][0]["song_id"] is None


def test_invalid_or_other_user_song_id_returns_400(client: TestClient) -> None:
    """存在しない song_id・他ユーザーの song_id 参照は POST / PUT ともに 400 で拒否すること。"""
    _login(client)

    with client.app.state.session_factory() as db:
        other_song = Song(
            user_id="other-user",
            title="他人の曲",
            confirmed_bpm=90,
        )
        db.add(other_song)
        db.commit()
        db.refresh(other_song)
        other_song_id = other_song.song_id

    for bad_song_id in ("missing-song-id", other_song_id):
        res_post = client.post(
            "/api/menus",
            json={"name": "不正参照", "steps": [_step_payload(song_id=bad_song_id)]},
        )
        assert res_post.status_code == 400

    # 既存メニューへの PUT が 400 で失敗しても既存データは保持される
    valid_menu = client.post(
        "/api/menus",
        json={"name": "元の名前", "steps": [_step_payload(name="元のステップ")]},
    ).json()
    res_put = client.put(
        f"/api/menus/{valid_menu['menu_id']}",
        json={"name": "変更後", "steps": [_step_payload(song_id=other_song_id)]},
    )
    assert res_put.status_code == 400

    after = client.get(f"/api/menus/{valid_menu['menu_id']}").json()
    assert after["name"] == "元の名前"
    assert [s["name"] for s in after["steps"]] == ["元のステップ"]


def test_menu_user_isolation(client: TestClient) -> None:
    """他ユーザーのメニューが一覧から分離され、詳細・更新・複製・削除で 404 になること。"""
    _login(client)

    with client.app.state.session_factory() as db:
        other_menu = PracticeMenu(
            user_id="other-user",
            name="他ユーザーのメニュー",
            total_duration_sec=60,
        )
        db.add(other_menu)
        db.flush()
        db.add(
            PracticeStep(
                menu_id=other_menu.menu_id,
                user_id="other-user",
                sort_order=0,
                name="他ユーザーステップ",
            )
        )
        db.commit()
        other_menu_id = other_menu.menu_id

    assert client.get("/api/menus").json() == {"menus": []}
    assert client.get(f"/api/menus/{other_menu_id}").status_code == 404
    assert (
        client.put(f"/api/menus/{other_menu_id}", json={"name": "x", "steps": []}).status_code
        == 404
    )
    assert client.post(f"/api/menus/{other_menu_id}/duplicate").status_code == 404
    assert client.delete(f"/api/menus/{other_menu_id}").status_code == 404


def test_menu_validation_errors(client: TestClient) -> None:
    """設計書のバリデーション違反リクエストがすべて 422 で拒否されること。"""
    _login(client)

    # 50ステップは許可、51ステップは拒否
    res_50 = client.post(
        "/api/menus",
        json={"name": "50件", "steps": [_step_payload(name=f"s{i}") for i in range(50)]},
    )
    assert res_50.status_code == 201

    res_51 = client.post(
        "/api/menus",
        json={"name": "51件", "steps": [_step_payload(name=f"s{i}") for i in range(51)]},
    )
    assert res_51.status_code == 422

    invalid_menu_payloads = [
        {"name": "", "steps": []},
        {"name": "   ", "steps": []},
        {"name": "a" * 101, "steps": []},
        # M1
        {"name": "m", "steps": [_step_payload(name="   ")]},
        {"name": "m", "steps": [_step_payload(name="n" * 101)]},
        {"name": "m", "steps": [_step_payload(memo="x" * 501)]},
        # M2
        {"name": "m", "steps": [_step_payload(duration_type="TIME", duration_value=0)]},
        {"name": "m", "steps": [_step_payload(duration_type="TIME", duration_value=3601)]},
        {"name": "m", "steps": [_step_payload(duration_type="BARS", duration_value=513)]},
        # M3
        {"name": "m", "steps": [_step_payload(bpm_fixed=19)]},
        {"name": "m", "steps": [_step_payload(bpm_fixed=301)]},
        {"name": "m", "steps": [_step_payload(bpm_mode="TRAINER", bpm_start=120, bpm_end=120)]},
        {"name": "m", "steps": [_step_payload(bpm_mode="TRAINER", bpm_start=130, bpm_end=120)]},
        {"name": "m", "steps": [_step_payload(bpm_start=19, bpm_end=120)]},
        {"name": "m", "steps": [_step_payload(bpm_start=80, bpm_end=301)]},
        {"name": "m", "steps": [_step_payload(bpm_step=0)]},
        {"name": "m", "steps": [_step_payload(bpm_step=101)]},
        {"name": "m", "steps": [_step_payload(bpm_interval_unit="bars", bpm_interval_value=0)]},
        {"name": "m", "steps": [_step_payload(bpm_interval_unit="bars", bpm_interval_value=65)]},
        {"name": "m", "steps": [_step_payload(bpm_interval_unit="seconds", bpm_interval_value=4)]},
        {"name": "m", "steps": [_step_payload(bpm_interval_unit="seconds", bpm_interval_value=601)]},
        # M4
        {"name": "m", "steps": [_step_payload(time_signature="4/4", accent_beats=[0])]},
        {"name": "m", "steps": [_step_payload(time_signature="4/4", accent_beats=[5])]},
        {"name": "m", "steps": [_step_payload(time_signature="2/4", accent_beats=[3])]},
        {
            "name": "m",
            "steps": [_step_payload(time_signature="6/8", subdivision="eighth", accent_beats=[7])],
        },
        {
            "name": "m",
            "steps": [_step_payload(time_signature="7/8", subdivision="eighth", accent_beats=[8])],
        },
        # M5
        {"name": "m", "steps": [_step_payload(time_signature="6/8", subdivision="quarter")]},
        {"name": "m", "steps": [_step_payload(time_signature="7/8", subdivision="quarter")]},
        {"name": "m", "steps": [_step_payload(swing_percent=101)]},
        # M6
        {"name": "m", "steps": [_step_payload(mute_sound_bars=0)]},
        {"name": "m", "steps": [_step_payload(mute_silent_bars=65)]},
        # M7
        {"name": "m", "steps": [_step_payload(drum_pattern="8shuffle")]},
        {"name": "m", "steps": [_step_payload(drum_pattern="INVALID")]},
        {"name": "m", "steps": [_step_payload(drum_volume=101)]},
        {"name": "m", "steps": [_step_payload(drum_fill_interval=2)]},
        {"name": "m", "steps": [_step_payload(drum_humanize=-1)]},
        # M8
        {"name": "m", "steps": [_step_payload(repeat_count=0)]},
        {"name": "m", "steps": [_step_payload(repeat_count=100)]},
    ]
    for payload in invalid_menu_payloads:
        res = client.post("/api/menus", json=payload)
        assert res.status_code == 422, f"payload={payload} got {res.status_code}"

    # 6/8・7/8 + eighth は許可
    for sig in ("6/8", "7/8"):
        res_ok = client.post(
            "/api/menus",
            json={
                "name": sig,
                "steps": [_step_payload(time_signature=sig, subdivision="eighth")],
            },
        )
        assert res_ok.status_code == 201


def test_total_duration_calculations() -> None:
    """合計時間の純粋計算（TIME / BARS FIXED / TRAINER bars・seconds / 6/8・7/8 / repeat / is_rest）を検証する。"""
    # 空メニュー
    assert calculate_menu_total_duration_sec([]) == 0

    # TIME モード
    assert calculate_step_single_duration_sec(_make_step_ns(duration_type="TIME", duration_value=75)) == 75.0

    # BARS FIXED: 各拍子の quarter_beats_per_bar
    cases = [
        ("2/4", 4, 120, 4.0),   # 4 * 2 * 60 / 120
        ("3/4", 4, 120, 6.0),   # 4 * 3 * 60 / 120
        ("4/4", 4, 120, 8.0),   # 4 * 4 * 60 / 120
        ("5/4", 4, 120, 10.0),  # 4 * 5 * 60 / 120
        ("6/8", 4, 120, 6.0),   # 4 * 3 * 60 / 120
        ("7/8", 4, 120, 7.0),   # 4 * 3.5 * 60 / 120
    ]
    for sig, bars, bpm, expected in cases:
        step = _make_step_ns(
            duration_type="BARS",
            duration_value=bars,
            bpm_mode="FIXED",
            bpm_fixed=bpm,
            time_signature=sig,
            subdivision="eighth",
        )
        assert calculate_step_single_duration_sec(step) == pytest.approx(expected)

    # is_rest=True の場合は bpm_mode="TRAINER" でも bpm_fixed を使う
    rest_step = _make_step_ns(
        duration_type="BARS",
        duration_value=4,
        bpm_mode="TRAINER",
        bpm_fixed=120,
        bpm_start=60,
        bpm_end=180,
        is_rest=True,
    )
    assert calculate_step_single_duration_sec(rest_step) == pytest.approx(8.0)

    # BARS TRAINER (bars): 4/4, 6小節, 60 -> 120 (step 60, 2小節ごと)
    # 1-2小節: BPM 60 (4s * 2 = 8s), 3-4小節: BPM 120 (2s * 2 = 4s), 5-6小節: BPM 120頭打ち (4s) -> 16s
    trainer_bars = _make_step_ns(
        duration_type="BARS",
        duration_value=6,
        bpm_mode="TRAINER",
        bpm_start=60,
        bpm_end=120,
        bpm_step=60,
        bpm_interval_unit="bars",
        bpm_interval_value=2,
        time_signature="4/4",
    )
    assert calculate_step_single_duration_sec(trainer_bars) == pytest.approx(16.0)

    # BARS TRAINER (seconds): 4/4, 5小節, BPM 90 -> 120 (step 30, 8秒ごと)
    # 1-3小節: BPM 90 (2.6666... * 3 = 8.0s, epsilon で昇速), 4-5小節: BPM 120 (2.0 * 2 = 4.0s) -> 12.0s
    trainer_seconds = _make_step_ns(
        duration_type="BARS",
        duration_value=5,
        bpm_mode="TRAINER",
        bpm_start=90,
        bpm_end=120,
        bpm_step=30,
        bpm_interval_unit="seconds",
        bpm_interval_value=8,
        time_signature="4/4",
    )
    assert calculate_step_single_duration_sec(trainer_seconds) == pytest.approx(12.0)

    # repeat_count と最終 round(): 0.4s * 1 + 0.4s * 1 = 0.8s -> round = 1s（途中丸めなら 0s になる）
    # 4/4, 1小節, BPM 100 -> 2.4s, repeat 1 * 2ステップ = 4.8s -> round = 5s
    frac_step = _make_step_ns(
        duration_type="BARS",
        duration_value=1,
        bpm_mode="FIXED",
        bpm_fixed=100,
        time_signature="4/4",
        repeat_count=1,
    )
    assert calculate_menu_total_duration_sec([frac_step, frac_step]) == 5

    # repeat_count 反映
    repeat_step = _make_step_ns(
        duration_type="BARS",
        duration_value=2,
        bpm_mode="FIXED",
        bpm_fixed=120,
        time_signature="4/4",
        repeat_count=3,
    )
    assert calculate_menu_total_duration_sec([repeat_step]) == 12

    # 0.5秒境界の四捨五入（偶数丸めの 2 ではなく JS Math.round() と同じ 3 になること）
    half_sec_step = _make_step_ns(
        duration_type="BARS",
        duration_value=1,
        bpm_mode="FIXED",
        bpm_fixed=96,
        time_signature="4/4",
        repeat_count=1,
    )
    assert calculate_step_single_duration_sec(half_sec_step) == pytest.approx(2.5)
    assert calculate_menu_total_duration_sec([half_sec_step]) == 3
