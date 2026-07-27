import sys
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    port: int = 3005
    # The worker process (worker_main.py) has no business HTTP surface —
    # this is just where its own /health/* routes listen, a separate
    # port since it's a genuinely separate container/process from the API.
    worker_port: int = 3015
    host: str = "0.0.0.0"
    env: Literal["development", "production", "test"] = "development"

    # No default on purpose — see restaurant-service's identical-in-spirit
    # config.py for why.
    database_url: str

    # Saga participant: consumes order.created (charge) and
    # driver.assignment_failed (compensating refund), publishes
    # payment.succeeded/failed/refunded.
    rabbitmq_url: str = "amqp://localhost:5672"

    # Where spans are sent (OTLP/HTTP) — the Collector, not Jaeger directly.
    otel_exporter_otlp_endpoint: str = "http://localhost:4318/v1/traces"
    # Where metrics are sent (OTLP/HTTP) — the Collector, not Prometheus
    # directly; the Collector's own `prometheus` exporter is what
    # Prometheus actually scrapes.
    otel_exporter_otlp_metrics_endpoint: str = "http://localhost:4318/v1/metrics"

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

    @field_validator("rabbitmq_url")
    @classmethod
    def validate_rabbitmq_url(cls, v: str) -> str:
        if not v.startswith(("amqp://", "amqps://")):
            raise ValueError("rabbitmq_url must be an amqp:// or amqps:// connection string")
        return v

    @property
    def cors_allowed_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_allowed_origins.split(",")]

    class Config:
        env_file = ".env"
        extra = "ignore"


try:
    settings = Settings()
except Exception as exc:
    print("[payment-service] Invalid environment configuration:", file=sys.stderr)
    print(f"  {exc}", file=sys.stderr)
    sys.exit(1)
