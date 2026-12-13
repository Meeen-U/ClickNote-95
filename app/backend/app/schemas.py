"""FastAPI リクエスト／レスポンスの Pydantic スキーマ定義。"""

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str
    database: str


class LoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class AuthStatusResponse(BaseModel):
    authenticated: bool
    user_id: str | None = None
