"""Same setup as ./metrics.py, for the worker process specifically — see
tracing_worker.py for why this needs its own MeterProvider and distinct
service.name. matching_latency_seconds (recorded in events/consumer.py)
is the only histogram this process ever records — no
http_request_duration_seconds view needed here, since the worker has no
business HTTP surface to measure.
"""

from opentelemetry import metrics
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.metrics.view import ExplicitBucketHistogramAggregation, View
from opentelemetry.sdk.resources import Resource

from app.core.config import settings
from app.core.tracing_worker import SERVICE_NAME

# Driver matching is a DB insert + a publish, not a network round trip to
# an external system — sub-second is the expected scale.
_MATCHING_LATENCY_BUCKETS_SECONDS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10)

_reader = PeriodicExportingMetricReader(
    OTLPMetricExporter(endpoint=settings.otel_exporter_otlp_metrics_endpoint),
    export_interval_millis=5000,
)
# Exported so worker_main.py's shutdown hook can call .shutdown() on it —
# flushes any counters/histograms recorded since the last periodic
# export instead of losing that last sliver on exit.
meter_provider = MeterProvider(
    resource=Resource.create({"service.name": SERVICE_NAME}),
    metric_readers=[_reader],
    views=[
        View(
            instrument_name="matching_latency_seconds",
            aggregation=ExplicitBucketHistogramAggregation(_MATCHING_LATENCY_BUCKETS_SECONDS),
        ),
    ],
)
metrics.set_meter_provider(meter_provider)

meter = metrics.get_meter(SERVICE_NAME)
