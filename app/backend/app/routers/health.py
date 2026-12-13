"""起動時ウォームアップ・死活監視用ヘルスチェックルーター。"""

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.orm import Session

from app.database import check_db_connection, iter_db_session
from app.schemas import HealthResponse

router = APIRouter(tags=["health"])


def _get_db(request: Request):
    yield from iter_db_session(request.app.state.session_factory)


@router.get("/health", response_model=HealthResponse)
def health_check(response: Response, db: Session = Depends(_get_db)) -> HealthResponse:
    """バックエンドと PostgreSQL の疎通確認（認証不要・ウォームアップ兼用）。"""
    if not check_db_connection(db):
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return HealthResponse(status="error", database="unavailable")
    return HealthResponse(status="ok", database="ok")
