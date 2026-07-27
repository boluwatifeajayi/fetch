import logging
import uuid

from opentelemetry import context as otel_context
from opentelemetry import trace
from opentelemetry.trace import SpanKind, StatusCode
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.logging import request_id_var
from app.core.tracing import propagator, tracer

logger = logging.getLogger(__name__)


class TracingMiddleware(BaseHTTPMiddleware):
    """Every incoming request gets its own span automatically. Nothing
    extracts an incoming traceparent header on its own — request.headers
    is just data until something calls propagator.extract() on it — so
    this does that explicitly first, then starts the span as a child of
    whatever that produces (the gateway's span, if it sent one; a fresh
    root span otherwise, e.g. hitting this service directly).

    Registered *before* RequestIdMiddleware (see main.py) so it runs
    closer to the route handler — RequestIdMiddleware is outermost and
    must set the request_id contextvar before this middleware's dispatch
    reads it into the span's attributes.
    """

    async def dispatch(self, request: Request, call_next) -> Response:
        parent_context = propagator.extract(dict(request.headers))
        span = tracer.start_span(
            f"{request.method} {request.url.path}",
            context=parent_context,
            kind=SpanKind.SERVER,
            attributes={
                "http.method": request.method,
                "http.route": request.url.path,
                "request.id": request_id_var.get(""),
            },
        )
        token = otel_context.attach(trace.set_span_in_context(span, parent_context))
        try:
            response = await call_next(request)
            span.set_attribute("http.status_code", response.status_code)
            if response.status_code >= 500:
                span.set_status(StatusCode.ERROR)
            return response
        except Exception as exc:
            span.record_exception(exc)
            span.set_status(StatusCode.ERROR)
            raise
        finally:
            otel_context.detach(token)
            span.end()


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
