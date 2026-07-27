"""Same setup as ./metrics.py, for the worker process specifically — see
tracing_worker.py for why this needs its own MeterProvider and distinct
service.name.
"""

from opentelemetry import metrics
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.resources import Resource

from app.core.config import settings
from app.core.tracing_worker import SERVICE_NAME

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
)
metrics.set_meter_provider(meter_provider)

meter = metrics.get_meter(SERVICE_NAME)
