"""The API half of the API/worker split: HTTP only — request
validation, authentication, business commands, immediate responses.
Every piece of async work (the saga consumer) now lives in
worker_main.py, a genuinely separate process — this file owns no
RabbitMQ connection of any kind. payments.py's routes are pure Postgres
CRUD; publishing payment.succeeded/failed/refunded is entirely the
worker's job, reacting to consumed saga events.
"""

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

# Must be imported before anything that might create a span/metric — the
# global TracerProvider/MeterProvider need to exist first.
from app.core import tracing  # noqa: F401
from app.core import metrics  # noqa: F401
from app.api import health, payments
from app.core.config import settings
from app.core.exceptions import AppError
from app.core.logging import configure_logging
from app.core.metrics import meter_provider
from app.core.middleware import (
    BodySizeLimitMiddleware,
    MetricsMiddleware,
    RequestIdMiddleware,
    SecurityHeadersMiddleware,
    TracingMiddleware,
)
from app.core.tracing import tracer_provider
from app.db.session import engine

logger = configure_logging("payment-service")


# Shutdown cleanup lives in the post-yield block rather than a signal
# handler: uvicorn installs its own SIGTERM/SIGINT handlers to drive its
# native graceful HTTP shutdown, and a second handler here would just
# replace uvicorn's instead of running alongside it.
@asynccontextmanager
async def lifespan(app: FastAPI):
    health.mark_started()
    yield
    health.mark_shutting_down()
    engine.dispose()
    tracer_provider.shutdown()
    meter_provider.shutdown()


app = FastAPI(
    title="Payment Service",
    description="Payment Microservice for Fetch application",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    # An explicit allowlist, not "*" — see restaurant-service's
    # identical-in-spirit main.py for why allow_origins=["*"] +
    # allow_credentials=True is a dangerous combination to begin with.
    allow_origins=settings.cors_allowed_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(BodySizeLimitMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(TracingMiddleware)
app.add_middleware(MetricsMiddleware)
# Starlette wraps middleware in reverse registration order, so the last one
# added is outermost — RequestIdMiddleware must be added last so the
# contextvar it sets is visible to everything inside it (CORS and
# TracingMiddleware included — TracingMiddleware reads request_id_var
# into its span's attributes, which only works because RequestIdMiddleware
# is still outside it).
app.add_middleware(RequestIdMiddleware)


@app.exception_handler(AppError)
def handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"error": type(exc).__name__, "message": exc.message})


# Mirrors the Node services' error-handler fallback: log the full error
# server-side (requestId comes along automatically via the contextvar),
# but never leak internals to the client.
@app.exception_handler(Exception)
def handle_unexpected_error(_request: Request, exc: Exception) -> JSONResponse:
    logger.error(f"unhandled error: {exc}", exc_info=True)
    return JSONResponse(status_code=500, content={"error": "InternalServerError", "message": "Something went wrong"})


app.include_router(health.router, prefix="/health", tags=["Health"])
app.include_router(payments.router, prefix="/payments", tags=["Payments"])
