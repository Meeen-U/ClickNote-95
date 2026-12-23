"""FastAPI リクエスト／レスポンスの Pydantic スキーマ定義。"""

from datetime import date as DateType, datetime
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class HealthResponse(BaseModel):
    status: str
    database: str


class LoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class AuthStatusResponse(BaseModel):
    authenticated: bool
    user_id: str | None = None


class PracticeRecordCreate(BaseModel):
    client_session_id: str = Field(min_length=1, max_length=64)
    duration_sec: int = Field(ge=1)
    recorded_at: datetime | None = None
    source_type: Literal["FREE", "MENU_RUN"] = "FREE"
    menu_id: str | None = Field(default=None, max_length=36)
    step_id: str | None = Field(default=None, max_length=36)
    completed: bool = True
    has_skip: bool = False


class PracticeRecordOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    record_id: str
    client_session_id: str
    practiced_date: DateType
    duration_sec: int
    source_type: str
    completed: bool
    has_skip: bool


class PracticeSummaryResponse(BaseModel):
    today_date: DateType
    today_duration_sec: int
    current_streak_days: int
    longest_streak_days: int
    total_duration_sec: int
    streak_threshold_sec: int


class PracticeRecordCreateResponse(BaseModel):
    record: PracticeRecordOut
    duplicate: bool
    summary: PracticeSummaryResponse


class DailyPracticeItem(BaseModel):
    """ヒートマップ用の日別練習集計 1 日分。"""

    date: DateType
    duration_sec: int
    streak_qualified: bool


class MonthlyPracticeResponse(BaseModel):
    """月別の日次練習集計レスポンス。"""

    year: int
    month: int
    today_date: DateType
    streak_threshold_sec: int
    days: list[DailyPracticeItem]


ClickSoundType = Literal["electronic", "woodblock", "hihat"]
CountInBarsType = Literal[0, 1, 2, 4]


class UserSettingsUpdate(BaseModel):
    """ユーザー設定の更新リクエスト。"""

    click_sound: ClickSoundType
    click_volume: int = Field(ge=0, le=100)
    drum_volume: int = Field(ge=0, le=100)
    count_in_bars: CountInBarsType


class UserSettingsResponse(BaseModel):
    """ユーザー設定のレスポンス。"""

    model_config = ConfigDict(from_attributes=True)

    click_sound: ClickSoundType
    click_volume: int
    drum_volume: int
    count_in_bars: CountInBarsType


# ---------------------------------------------------------------------------
# Sprint 7: 曲リスト（song）および練習メニュー（practice_menu / practice_step）
# ---------------------------------------------------------------------------

TIME_SIGNATURE_BEATS: dict[str, int] = {
    "2/4": 2,
    "3/4": 3,
    "4/4": 4,
    "5/4": 5,
    "6/8": 6,
    "7/8": 7,
}

# app/frontend/js/audio/drum-patterns.js の全40パターンID（原文スペル維持）
VALID_DRUM_PATTERN_IDS: tuple[str, ...] = (
    "8beat_1",
    "8beat_2",
    "8beat_3",
    "8shufle",
    "16beat_1",
    "16beat_2",
    "16shufle",
    "ROCK",
    "HARD",
    "METAL_1",
    "METAL_2",
    "THRASH",
    "PUNK",
    "DnB",
    "FUNK_1",
    "FUNK_2",
    "HIPHOP",
    "R'nR",
    "POP_1",
    "POP_2",
    "POP_3",
    "DANCE_1",
    "DANCE_2",
    "DANCE_3",
    "DANCE_4",
    "3per4",
    "6per8",
    "5per4_1",
    "5per4_2",
    "LATIN",
    "BALLAD_1",
    "BALLAD_2",
    "BLUES_1",
    "BLUES_2",
    "JAZZ_1",
    "JAZZ_2",
    "METRO_3",
    "METRO_4",
    "METRO_5",
    "METRO",
)
VALID_DRUM_PATTERN_ID_SET: frozenset[str] = frozenset(VALID_DRUM_PATTERN_IDS)

DurationType = Literal["TIME", "BARS"]
BpmModeType = Literal["FIXED", "TRAINER"]
BpmIntervalUnitType = Literal["bars", "seconds"]
TimeSignatureType = Literal["2/4", "3/4", "4/4", "5/4", "6/8", "7/8"]
SubdivisionType = Literal["quarter", "eighth", "sixteenth", "triplet"]
DrumFillIntervalType = Literal[0, 4, 8, 16]


def _strip_required_str(value: object) -> object:
    if isinstance(value, str):
        return value.strip()
    return value


def _normalize_optional_str(value: object) -> object:
    if isinstance(value, str):
        stripped = value.strip()
        return stripped if stripped else None
    return value


class SongPayload(BaseModel):
    """曲登録・更新リクエストの共通スキーマ。"""

    title: str = Field(min_length=1, max_length=200)
    confirmed_bpm: int = Field(ge=20, le=300)
    musical_key: str | None = Field(default=None, max_length=64)
    youtube_video_id: str | None = Field(default=None, max_length=64)
    beat_offset_ms: int = Field(default=0, ge=-60000, le=60000)

    @field_validator("title", mode="before")
    @classmethod
    def strip_title(cls, value: object) -> object:
        return _strip_required_str(value)

    @field_validator("musical_key", "youtube_video_id", mode="before")
    @classmethod
    def normalize_optional_fields(cls, value: object) -> object:
        return _normalize_optional_str(value)


class SongCreate(SongPayload):
    """曲登録リクエスト。"""


class SongUpdate(SongPayload):
    """曲更新リクエスト。"""


class SongResponse(BaseModel):
    """曲レスポンス。"""

    model_config = ConfigDict(from_attributes=True)

    song_id: str
    title: str
    confirmed_bpm: int
    musical_key: str | None
    youtube_video_id: str | None
    beat_offset_ms: int
    created_at: datetime
    updated_at: datetime


class SongListResponse(BaseModel):
    """曲一覧レスポンス。"""

    songs: list[SongResponse]


class PracticeStepInput(BaseModel):
    """練習ステップ作成・更新リクエスト（M1〜M10＋曲紐づけ）。"""

    song_id: str | None = Field(default=None, max_length=36)

    # M1
    name: str = Field(min_length=1, max_length=100)
    memo: str = Field(default="", max_length=500)

    # M2
    duration_type: DurationType = "TIME"
    duration_value: int = Field(default=60, ge=1, le=3600)

    # M3
    bpm_mode: BpmModeType = "FIXED"
    bpm_fixed: int = Field(default=120, ge=20, le=300)
    bpm_start: int = Field(default=80, ge=20, le=299)
    bpm_end: int = Field(default=120, ge=21, le=300)
    bpm_step: int = Field(default=4, ge=1, le=100)
    bpm_interval_unit: BpmIntervalUnitType = "bars"
    bpm_interval_value: int = Field(default=4, ge=1, le=600)

    # M4
    time_signature: TimeSignatureType = "4/4"
    accent_beats: list[int] = Field(default_factory=lambda: [1])

    # M5
    subdivision: SubdivisionType = "quarter"
    swing_percent: int = Field(default=0, ge=0, le=100)

    # M6
    mute_enabled: bool = False
    mute_sound_bars: int = Field(default=2, ge=1, le=64)
    mute_silent_bars: int = Field(default=2, ge=1, le=64)

    # M7
    drum_enabled: bool = False
    drum_pattern: str = Field(default="8beat_1", min_length=1, max_length=32)
    drum_volume: int = Field(default=80, ge=0, le=100)
    drum_fill_interval: DrumFillIntervalType = 4
    drum_humanize: int = Field(default=0, ge=0, le=100)
    drum_click_overlay: bool = False

    # M8
    repeat_count: int = Field(default=1, ge=1, le=99)

    # M9
    record_max_bpm: bool = False
    record_success_count: bool = False

    # M10
    is_rest: bool = False

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: object) -> object:
        return _strip_required_str(value)

    @field_validator("song_id", mode="before")
    @classmethod
    def normalize_song_id(cls, value: object) -> object:
        return _normalize_optional_str(value)

    @field_validator("drum_pattern")
    @classmethod
    def validate_drum_pattern(cls, value: str) -> str:
        if value not in VALID_DRUM_PATTERN_ID_SET:
            raise ValueError(f"無効なドラムパターンIDです: {value}")
        return value

    @model_validator(mode="after")
    def validate_step_constraints(self) -> "PracticeStepInput":
        # M2: 長さ（TIME: 1..3600 / BARS: 1..512）
        if self.duration_type == "BARS" and self.duration_value > 512:
            raise ValueError("BARS モードの duration_value は 1〜512 の範囲で指定してください。")

        # M3: 昇速間隔（bars: 1..64 / seconds: 5..600）
        if self.bpm_interval_unit == "bars":
            if not (1 <= self.bpm_interval_value <= 64):
                raise ValueError("bars モードの bpm_interval_value は 1〜64 の範囲で指定してください。")
        else:
            if not (5 <= self.bpm_interval_value <= 600):
                raise ValueError("seconds モードの bpm_interval_value は 5〜600 の範囲で指定してください。")

        # M3: 休憩以外かつ TRAINER のときは bpm_start < bpm_end 必須
        if not self.is_rest and self.bpm_mode == "TRAINER":
            if self.bpm_start >= self.bpm_end:
                raise ValueError("TRAINER モードでは bpm_start は bpm_end より小さくしてください。")

        # M5: 6/8・7/8 では quarter 不可
        if self.time_signature in ("6/8", "7/8") and self.subdivision == "quarter":
            raise ValueError(f"{self.time_signature} 拍子では quarter サブディビジョンは指定できません。")

        # M4: accent_beats は 1..拍数 の範囲で重複除去＋昇順ソート
        max_beat = TIME_SIGNATURE_BEATS[self.time_signature]
        for beat in self.accent_beats:
            if beat < 1 or beat > max_beat:
                raise ValueError(
                    f"{self.time_signature} 拍子の accent_beats は 1〜{max_beat} の範囲で指定してください。"
                )
        self.accent_beats = sorted(set(self.accent_beats))

        return self


class PracticeStepResponse(BaseModel):
    """練習ステップレスポンス。"""

    model_config = ConfigDict(from_attributes=True)

    step_id: str
    menu_id: str
    sort_order: int
    song_id: str | None

    name: str
    memo: str
    duration_type: DurationType
    duration_value: int
    bpm_mode: BpmModeType
    bpm_fixed: int
    bpm_start: int
    bpm_end: int
    bpm_step: int
    bpm_interval_unit: BpmIntervalUnitType
    bpm_interval_value: int
    time_signature: TimeSignatureType
    accent_beats: list[int]
    subdivision: SubdivisionType
    swing_percent: int
    mute_enabled: bool
    mute_sound_bars: int
    mute_silent_bars: int
    drum_enabled: bool
    drum_pattern: str
    drum_volume: int
    drum_fill_interval: DrumFillIntervalType
    drum_humanize: int
    drum_click_overlay: bool
    repeat_count: int
    record_max_bpm: bool
    record_success_count: bool
    is_rest: bool

    @field_validator("accent_beats", mode="before")
    @classmethod
    def parse_accent_beats(cls, value: object) -> object:
        if isinstance(value, str):
            return json.loads(value)
        return value


class MenuPayload(BaseModel):
    """練習メニュー作成・更新リクエストの共通スキーマ。"""

    name: str = Field(min_length=1, max_length=100)
    steps: list[PracticeStepInput] = Field(default_factory=list, max_length=50)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: object) -> object:
        return _strip_required_str(value)


class MenuCreate(MenuPayload):
    """練習メニュー作成リクエスト。"""


class MenuUpdate(MenuPayload):
    """練習メニュー更新リクエスト。"""


class MenuSummaryResponse(BaseModel):
    """練習メニュー一覧サマリーレスポンス。"""

    menu_id: str
    name: str
    step_count: int
    total_duration_sec: int
    created_at: datetime
    updated_at: datetime


class MenuListResponse(BaseModel):
    """練習メニュー一覧レスポンス。"""

    menus: list[MenuSummaryResponse]


class MenuDetailResponse(BaseModel):
    """練習メニュー詳細レスポンス。"""

    model_config = ConfigDict(from_attributes=True)

    menu_id: str
    name: str
    total_duration_sec: int
    created_at: datetime
    updated_at: datetime
    steps: list[PracticeStepResponse]


