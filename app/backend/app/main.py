"""FastAPI アプリケーションのエントリーポイント（API＋フロントエンド同一オリジン配信）。"""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from sqlalchemy import Engine

from app.auth import LoginRateLimiter
from app.config import Settings, get_settings
from app.database import create_db_engine, create_session_factory, init_db
from app.routers import auth as auth_router
from app.routers import health as health_router
from app.routers import menus as menus_router
from app.routers import practice as practice_router
from app.routers import settings as settings_router
from app.routers import songs as songs_router


def create_app(
    settings: Settings | None = None,
    engine: Engine | None = None,
) -> FastAPI:
    """テスト時にも設定・DBエンジンを差し替えられる FastAPI アプリファクトリ。"""
    app_settings = settings or get_settings()
    db_engine = engine or create_db_engine(app_settings.database_url)
    session_factory = create_session_factory(db_engine)
    rate_limiter = LoginRateLimiter(
        max_attempts=app_settings.login_max_attempts,
        lockout_seconds=app_settings.login_lockout_seconds,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        init_db(db_engine)
        yield
        if engine is None:
            db_engine.dispose()

    app = FastAPI(
        title="ClickNote 95 API",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.state.settings = app_settings
    app.state.engine = db_engine
    app.state.session_factory = session_factory
    app.state.rate_limiter = rate_limiter

    app.include_router(health_router.router)
    app.include_router(auth_router.router)
    app.include_router(practice_router.router)
    app.include_router(settings_router.router)
    app.include_router(songs_router.router)
    app.include_router(menus_router.router)

    # 同一オリジン構成: API ルート登録後に app/frontend をルートパスへマウント
    if app_settings.frontend_dir.is_dir():
        app.mount(
            "/",
            StaticFiles(directory=str(app_settings.frontend_dir), html=True),
            name="frontend",
        )

    return app


app = create_app()
