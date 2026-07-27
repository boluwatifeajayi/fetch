from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, Session

from app.core.config import settings

engine = create_engine(settings.database_url)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db() -> Session:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def ping_database() -> None:
    """Cheapest possible liveness check for the DB connection itself —
    raises on failure, letting callers (health.py's readiness check)
    decide how to turn that into a response rather than swallowing it
    here."""
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
