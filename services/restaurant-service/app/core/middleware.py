import logging
import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from app.core.logging import request_id_var

logger = logging.getLogger(__name__)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """The subset of Helmet's default headers that make sense for a pure
    JSON API (no Content-Security-Policy — this service's FastAPI /docs
    page renders Swagger UI's own script/CSS from a CDN, and a strict
    default-src 'self' CSP would break that page's rendering for no
    benefit, since nothing else here ever serves HTML)."""

    async def dispatch(self, request: Request, call_next) -> Response:
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        response.headers["X-Permitted-Cross-Domain-Policies"] = "none"
        return response


class BodySizeLimitMiddleware(BaseHTTPMiddleware):
    """Rejects a request whose declared Content-Length exceeds max_bytes
    before any handler (or Pydantic validation) touches the body.
    Content-Length-based, not a streaming byte-count — a client using
    chunked transfer-encoding without a Content-Length header could still
    send an oversized body; the standard, low-effort mitigation for that
    (and the one used here) is a reverse proxy / gateway-level cap in
    front of the service, not hand-rolled ASGI stream accounting for
    every backend."""

    def __init__(self, app, max_bytes: int = 100_000):
        super().__init__(app)
        self.max_bytes = max_bytes

    async def dispatch(self, request: Request, call_next) -> Response:
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                if int(content_length) > self.max_bytes:
                    return JSONResponse(
                        status_code=413,
                        content={
                            "error": "PayloadTooLarge",
                            "message": f"Request body exceeds {self.max_bytes} bytes",
                        },
                    )
            except ValueError:
                pass
        return await call_next(request)


class RequestIdMiddleware(BaseHTTPMiddleware):
    """Reads X-Request-ID from the gateway (or generates one if this
    service is hit directly), stores it in a contextvar so every log line
    for this request picks it up, and echoes it back in the response so
    the caller can quote it too.

    Also logs the request/response summary itself, from inside dispatch
    rather than a second middleware layer — this must run before the
    `finally` resets the contextvar, or the completion log would lose its
    requestId right before it's written.
    """

    async def dispatch(self, request: Request, call_next) -> Response:
        request_id = request.headers.get("x-request-id") or str(uuid.uuid4())
        token = request_id_var.set(request_id)
        try:
            response = await call_next(request)
            logger.info(f"{request.method} {request.url.path} {response.status_code}")
        finally:
            request_id_var.reset(token)
        response.headers["X-Request-ID"] = request_id
        return response
