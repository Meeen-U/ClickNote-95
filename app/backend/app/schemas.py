"""FastAPI リクエスト／レスポンスの Pydantic スキーマ定義。"""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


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
    practiced_date: date
    duration_sec: int
    source_type: str
    completed: bool
    has_skip: bool


class PracticeSummaryResponse(BaseModel):
    today_date: date
    today_duration_sec: int
    current_streak_days: int
    longest_streak_days: int
    total_duration_sec: int
    streak_threshold_sec: int


class PracticeRecordCreateResponse(BaseModel):
    record: PracticeRecordOut
    duplicate: bool
    summary: PracticeSummaryResponse
