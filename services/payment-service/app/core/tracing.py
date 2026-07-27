"""Sets up the OpenTelemetry SDK — a TracerProvider exporting spans over
OTLP/HTTP to the Collector (see infra/otel/otel-collector-config.yaml),
tagged with this service's name as a resource attribute.

Deliberately NOT using opentelemetry-instrumentation-fastapi/-sqlalchemy
auto-instrumentation packages: every span in this system is created
explicitly instead (HTTP handlers, RabbitMQ publish/consume, the
specific DB writes on the order-lifecycle path) — see order-service's
identical-in-spirit config/tracing.ts for the full rationale (this
codebase consistently prefers hand-rolled-and-understood over
black-box, the same choice already made for the retry/backoff helper).

Must be imported before anything that might create a span — main.py
imports this before its own FastAPI() app construction.

Not shared code with driver-matching-service's identical-in-spirit
module — same convention, separate per-service module, matching how
app/core/messaging.py etc. are already duplicated per service.
"""

from opentelemetry import propagate, trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.propagators.textmap import TextMapPropagator
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

from app.core.config import settings

SERVICE_NAME = "payment-service"

# Exported so the lifespan shutdown hook can call .shutdown() on it —
# flushes any spans still sitting in the BatchSpanProcessor's buffer
# instead of dropping them when the process exits.
tracer_provider = TracerProvider(resource=Resource.create({"service.name": SERVICE_NAME}))
tracer_provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=settings.otel_exporter_otlp_endpoint)))
trace.set_tracer_provider(tracer_provider)

# The W3C traceparent/tracestate header format (already the SDK's
# default, set explicitly for the same reason order-service's
# config/tracing.ts does — this is what carries trace context across
# both HTTP and, hand-carried through AMQP message headers instead of
# HTTP headers, across RabbitMQ).
propagate.set_global_textmap(TraceContextTextMapPropagator())
propagator: TextMapPropagator = propagate.get_global_textmap()

tracer = trace.get_tracer(SERVICE_NAME)
