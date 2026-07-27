// Sets up the OpenTelemetry Metrics SDK — a MeterProvider exporting to
// the same Collector as tracing.ts, over OTLP/HTTP's /v1/metrics
// endpoint (a separate path from /v1/traces; same host:port). The
// Collector's `prometheus` exporter (see infra/otel/otel-collector-
// config.yaml) then serves these for Prometheus to scrape — see
// infra/prometheus/prometheus.yml.
//
// Custom histogram bucket boundaries matter: OTel's SDK default
// boundaries (0, 5, 10, 25 ... 10000) are tuned for millisecond-scale
// values. Recording sub-second "_seconds" durations against those
// defaults collapses everything into the first bucket or two — verified
// live with a throwaway script before writing this, and confirmed empty/
// useless histogram data is exactly what that produces. Every `_seconds`
// histogram in this system gets an explicit `views` entry with
// Prometheus's own standard latency buckets instead.
//
// Not shared code with order-service/notification-service's identical-
// in-spirit copies — same convention, separate per-service module.
// Named imports, not `import pkg from "@opentelemetry/sdk-metrics"; const
// { MeterProvider, ... } = pkg;` — that pattern works under plain Node's
// ESM loader (verified in isolation) but fails under tsx specifically:
// tsx's dev-mode CJS/ESM interop resolves this package's default export
// to undefined, throwing "Cannot destructure property 'MeterProvider' of
// 'import_sdk_metrics.default' as it is undefined" the moment this
// service actually started. Named imports sidestep the default-export
// interop entirely, the same fix already used for ajv elsewhere in this
// codebase (a different default-export gotcha, same family).
import { MeterProvider, PeriodicExportingMetricReader, AggregationType } from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { metrics } from '@opentelemetry/api';

const SERVICE_NAME = 'gateway';
const OTLP_METRICS_ENDPOINT =
  process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || 'http://localhost:4318/v1/metrics';

// Prometheus client libraries' own long-standing default HTTP latency
// buckets — reused rather than invented, since they're already a
// reasonable general-purpose choice for sub-10-second request/response
// work.
const HTTP_LATENCY_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

// Exported so server.ts can call .shutdown() on it during graceful
// shutdown — that's what flushes any counters/histograms recorded since
// the last periodic export (every 5s) instead of losing that last
// sliver on exit.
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
