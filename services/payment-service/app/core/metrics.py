"""Sets up the OpenTelemetry Metrics SDK — see tracing.py for the
general rationale, and gateway's config/metrics.ts (Node) for why
histogram bucket boundaries matter (verified live before relying on
defaults). No histograms in this service's metric set, just counters, so
no custom `views` needed here.
"""

from opentelemetry import metrics
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.resources import Resource

from app.core.config import settings
from app.core.tracing import SERVICE_NAME

_reader = PeriodicExportingMetricReader(
    OTLPMetricExporter(endpoint=settings.otel_exporter_otlp_metrics_endpoint),
    export_interval_millis=5000,
)
_provider = MeterProvider(resource=Resource.create({"service.name": SERVICE_NAME}), metric_readers=[_reader])
metrics.set_meter_provider(_provider)

meter = metrics.get_meter(SERVICE_NAME)
