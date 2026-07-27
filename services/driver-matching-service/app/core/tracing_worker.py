"""Same setup as ./tracing.py, for the worker process specifically — a
genuinely separate OS process from the HTTP API (see worker_main.py: it
runs the saga consumer), so it needs its own TracerProvider, and a
distinct service.name ("driver-matching-service-worker") so Jaeger shows
it as its own node in the trace rather than merging its spans into
"driver-matching-service"'s.
"""

from opentelemetry import propagate, trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.propagators.textmap import TextMapPropagator
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

from app.core.config import settings

SERVICE_NAME = "driver-matching-service-worker"

# Exported so worker_main.py's shutdown hook can call .shutdown() on it —
# flushes any spans still sitting in the BatchSpanProcessor's buffer
# instead of dropping them when the process exits.
tracer_provider = TracerProvider(resource=Resource.create({"service.name": SERVICE_NAME}))
tracer_provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=settings.otel_exporter_otlp_endpoint)))
trace.set_tracer_provider(tracer_provider)

propagate.set_global_textmap(TraceContextTextMapPropagator())
propagator: TextMapPropagator = propagate.get_global_textmap()

tracer = trace.get_tracer(SERVICE_NAME)
