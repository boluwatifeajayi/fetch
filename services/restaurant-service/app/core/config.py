import sys
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    port: int = 3002
    host: str = "0.0.0.0"
    env: Literal["development", "production", "test"] = "development"

    # No default on purpose — a missing/malformed connection string
    # should fail loudly at startup (pydantic-settings raises here,
    # before FastAPI ever starts), not surface as a confusing SQLAlchemy
    # error the first time a request needs the database.
    database_url: str

    # auth-service base URL; we fetch GET {auth_service_url}/auth/public-key
    # once at startup and cache it in memory, so per-request JWT verification
    # never calls out to auth-service.
    auth_service_url: str = "http://localhost:3001"

    # Cache-aside read path for restaurant details / menu items.
    redis_url: str = "redis://localhost:6379/0"

    # Comma-separated list of origins allowed to make browser requests
    # directly against this service (this project has no frontend yet —
    # set this to its real origin(s) once one exists).
    cors_allowed_origins: str = "http://localhost:5173"

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, v: str) -> str:
        if not v.startswith(("postgresql://", "postgresql+psycopg://", "postgres://")):
            raise ValueError("database_url must be a postgresql:// (or postgresql+psycopg://) connection string")
        return v

    @field_validator("redis_url")
    @classmethod
    def validate_redis_url(cls, v: str) -> str:
        if not v.startswith("redis://"):
            raise ValueError("redis_url must be a redis:// connection string")
        return v

    @property
    def cors_allowed_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_allowed_origins.split(",")]

    class Config:
        env_file = ".env"
        extra = "ignore"


# One formatted failure path for every kind of startup misconfiguration —
# pydantic's own ValidationError is informative but prints as a raw
# traceback; catching it here and exiting cleanly matches the Node
# services' "[service] Invalid environment configuration: ..." format.
try:
    settings = Settings()
except Exception as exc:
    print("[restaurant-service] Invalid environment configuration:", file=sys.stderr)
    print(f"  {exc}", file=sys.stderr)
    sys.exit(1)
