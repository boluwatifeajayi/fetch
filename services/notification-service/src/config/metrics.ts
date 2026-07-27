// Sets up the OpenTelemetry Metrics SDK — see gateway's identical-in-
// spirit config/metrics.ts for the full rationale (custom histogram
// bucket boundaries especially).
// Named imports, not default-import-then-destructure — see order-
// service's config/metrics.ts for why (verified live: fails under tsx
// specifically).
import { MeterProvider, PeriodicExportingMetricReader, AggregationType } from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { metrics } from '@opentelemetry/api';

const SERVICE_NAME = 'notification-service';
const OTLP_METRICS_ENDPOINT =
  process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || 'http://localhost:4318/v1/metrics';

// Prometheus client libraries' own long-standing default HTTP latency
// buckets — same as gateway's, for Dashboard 2 (Service Health).
const HTTP_LATENCY_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

// Exported so server.ts can call .shutdown() on it during graceful
// shutdown — flushes any counters/histograms recorded since the last
// periodic export (every 5s) instead of losing that last sliver on exit.
export const meterProvider = new MeterProvider({
  resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
  readers: [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: OTLP_METRICS_ENDPOINT }),
      exportIntervalMillis: 5000,
    }),
  ],
  views: [
    {
      instrumentName: 'http_request_duration_seconds',
      aggregation: {
        type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
        options: { boundaries: HTTP_LATENCY_BUCKETS_SECONDS },
      },
    },
  ],
});
metrics.setGlobalMeterProvider(meterProvider);

export const meter = metrics.getMeter(SERVICE_NAME);
