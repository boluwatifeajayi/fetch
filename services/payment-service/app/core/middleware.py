import logging
import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.logging import request_id_var

logger = logging.getLogger(__name__)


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
