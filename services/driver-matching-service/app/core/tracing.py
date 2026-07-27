"""Sets up the OpenTelemetry SDK — see payment-service's identical-in-
spirit module for the full rationale. Not shared code (separate service,
separate venv), same convention, same underlying Collector.
"""

from opentelemetry import propagate, trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.propagators.textmap import TextMapPropagator
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

from app.core.config import settings

SERVICE_NAME = "driver-matching-service"

# Exported so the lifespan shutdown hook can call .shutdown() on it —
# that's what flushes any spans still sitting in the BatchSpanProcessor's
# buffer (it batches on a timer, not immediately per-span) instead of
# dropping them when the process exits.
tracer_provider = TracerProvider(resource=Resource.create({"service.name": SERVICE_NAME}))
tracer_provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=settings.otel_exporter_otlp_endpoint)))
trace.set_tracer_provider(tracer_provider)

propagate.set_global_textmap(TraceContextTextMapPropagator())
propagator: TextMapPropagator = propagate.get_global_textmap()

tracer = trace.get_tracer(SERVICE_NAME)
