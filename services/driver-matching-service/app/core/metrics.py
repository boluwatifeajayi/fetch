"""Sets up the OpenTelemetry Metrics SDK — see payment-service's
identical-in-spirit module for the general rationale. This service does
have a histogram (matching_latency_seconds), so it needs the same custom
bucket boundaries payment-service didn't — verified live (see gateway's
config/metrics.ts) that the SDK's default boundaries, tuned for
milliseconds, make a "_seconds" histogram useless.
"""

from opentelemetry import metrics
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.metrics.view import ExplicitBucketHistogramAggregation, View
from opentelemetry.sdk.resources import Resource

from app.core.config import settings
from app.core.tracing import SERVICE_NAME

# Driver matching is a DB insert + a publish, not a network round trip to
# an external system — sub-second is the expected scale.
_MATCHING_LATENCY_BUCKETS_SECONDS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10)
# Prometheus client libraries' own long-standing default HTTP latency
# buckets — same as gateway's, for Dashboard 2 (Service Health).
_HTTP_LATENCY_BUCKETS_SECONDS = (0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10)

_reader = PeriodicExportingMetricReader(
    OTLPMetricExporter(endpoint=settings.otel_exporter_otlp_metrics_endpoint),
    export_interval_millis=5000,
)
# Exported so the lifespan shutdown hook can call .shutdown() on it —
# flushes any counters/histograms recorded since the last periodic
# export (every 5s) instead of losing that last sliver on exit.
meter_provider = MeterProvider(
    resource=Resource.create({"service.name": SERVICE_NAME}),
    metric_readers=[_reader],
    views=[
        View(
            instrument_name="matching_latency_seconds",
            aggregation=ExplicitBucketHistogramAggregation(_MATCHING_LATENCY_BUCKETS_SECONDS),
        ),
        View(
            instrument_name="http_request_duration_seconds",
            aggregation=ExplicitBucketHistogramAggregation(_HTTP_LATENCY_BUCKETS_SECONDS),
        ),
    ],
)
metrics.set_meter_provider(meter_provider)

meter = metrics.get_meter(SERVICE_NAME)
