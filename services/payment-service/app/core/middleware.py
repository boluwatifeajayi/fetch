import logging
import time
import uuid

from opentelemetry import context as otel_context
from opentelemetry import trace
from opentelemetry.trace import SpanKind, StatusCode
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.logging import request_id_var
from app.core.metrics import meter
from app.core.tracing import propagator, tracer

logger = logging.getLogger(__name__)

# Same RED-metrics pattern as gateway's Node middleware.ts — Dashboard 2
# (Service Health) reads this uniformly across every service.
_http_requests_total = meter.create_counter("http_requests_total", description="Total HTTP requests handled")
_http_request_duration_seconds = meter.create_histogram(
    "http_request_duration_seconds", description="HTTP request duration in seconds", unit="s"
)


class MetricsMiddleware(BaseHTTPMiddleware):
    """Records http_requests_total/http_request_duration_seconds for
    every request — a separate middleware from TracingMiddleware
    (distinct signal, same request lifecycle), registered alongside it."""

    async def dispatch(self, request: Request, call_next) -> Response:
        start = time.monotonic()
        response = await call_next(request)
        duration_seconds = time.monotonic() - start
        # request.scope["route"] is populated by Starlette's routing layer
        # during call_next() (route matching happens inside the app, which
        # this middleware wraps) — .path there is the route *template*
        # ("/payments/{transaction_id}"), not the resolved URL. Verified
        # live that without this, every unique transaction ID became its
        # own `route` label value — an unbounded-cardinality trap. Falls
        # back to the raw path only for unmatched routes (404s), where
        # cardinality is bounded by actual bad/typo traffic, not normal
        # volume.
        route_obj = request.scope.get("route")
        route = route_obj.path if route_obj is not None else request.url.path
        attributes = {
            "method": request.method,
            "route": route,
            "status": str(response.status_code),
        }
        _http_requests_total.add(1, attributes)
        _http_request_duration_seconds.record(duration_seconds, attributes)
        return response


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
