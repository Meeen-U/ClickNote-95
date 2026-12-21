"""SQLAlchemy による PostgreSQL 接続・セッション管理モジュール。"""

from collections.abc import Generator

from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool


class Base(DeclarativeBase):
    """全 ORM モデルの基底クラス。"""


def normalize_database_url(url: str) -> str:
    """PostgreSQL URL を SQLAlchemy + psycopg3 形式へ正規化する。"""
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def _enable_sqlite_foreign_keys(dbapi_connection, _connection_record) -> None:
    """SQLite 接続時に外部キー制約（CASCADE / SET NULL）を有効化する。"""
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.close()


def create_db_engine(database_url: str) -> Engine:
    """データベース接続エンジンを生成する。"""
    normalized = normalize_database_url(database_url)
    if normalized.startswith("sqlite"):
        connect_args = {"check_same_thread": False}
        if ":memory:" in normalized:
            engine = create_engine(
                normalized,
                connect_args=connect_args,
                poolclass=StaticPool,
            )
        else:
            engine = create_engine(normalized, connect_args=connect_args)
        event.listen(engine, "connect", _enable_sqlite_foreign_keys)
        return engine

    return create_engine(
        normalized,
        pool_pre_ping=True,
    )


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    """SessionLocal ファクトリを生成する。"""
    return sessionmaker(autocommit=False, autoflush=False, bind=engine)


def init_db(engine: Engine) -> None:
    """未作成テーブルを作成する。"""
    # モデル定義を Base.metadata へ登録するためにインポートする
    from app import models  # noqa: F401

    Base.metadata.create_all(bind=engine)


def check_db_connection(db: Session) -> bool:
    """DB 疎通確認（SELECT 1）を行う。"""
    try:
        db.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


def iter_db_session(session_factory: sessionmaker[Session]) -> Generator[Session, None, None]:
    """リクエスト単位の DB セッションを提供するジェネレータ。"""
    db = session_factory()
    try:
        yield db
    finally:
        db.close()
