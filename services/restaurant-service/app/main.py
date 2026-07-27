from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import health, menu_items, restaurants
from app.core.config import settings
from app.core.exceptions import AppError
from app.core.logging import configure_logging
from app.core.middleware import BodySizeLimitMiddleware, RequestIdMiddleware, SecurityHeadersMiddleware
from app.core.security import load_public_key

logger = configure_logging("restaurant-service")


# Lifespan event to load the public key before the application starts
@asynccontextmanager
async def lifespan(app: FastAPI):
    await load_public_key(app)
    health.mark_started()
    yield


app = FastAPI(
    title="Restaurant Service",
    description="Restaurant Microservice for Fetch application",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    # An explicit allowlist, not "*" — allow_origins=["*"] combined with
    # allow_credentials=True is a known-invalid combination per the CORS
    # spec (browsers reject a literal wildcard when credentials are
    # allowed), and Starlette used to paper over that by reflecting
    # whatever Origin the request sent instead — which is "trust every
    # origin" with extra steps, not real access control.
    allow_origins=settings.cors_allowed_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(BodySizeLimitMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
# Starlette wraps middleware in reverse registration order, so the last one
# added is outermost — RequestIdMiddleware must be added last so the
# contextvar it sets is visible to everything inside it (CORS included).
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
app.include_router(restaurants.router, prefix="/restaurants", tags=["Restaurants"])
app.include_router(menu_items.router, prefix="/menu-items", tags=["Menu Items"])
