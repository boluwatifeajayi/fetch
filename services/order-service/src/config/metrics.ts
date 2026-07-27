// Sets up the OpenTelemetry Metrics SDK — see gateway's identical-in-
// spirit config/metrics.ts for the full rationale (custom histogram
// bucket boundaries especially — verified live that the SDK's defaults,
// tuned for milliseconds, make a "_seconds" histogram useless).
//
// This is the main HTTP/consumer process's meter (server.ts) — the
// outbox-publisher is a genuinely separate OS process with its own
// meter and its own service.name, see config/metrics-worker.ts.
// Named imports, not default-import-then-destructure — verified live
// that pattern fails under tsx specifically (works under plain Node's
// ESM loader, but tsx's dev-mode CJS/ESM interop resolves this
// package's default export to undefined at runtime). Same fix already
// applied to ajv elsewhere in this codebase, different package, same
// underlying default-export gotcha.
import { MeterProvider, PeriodicExportingMetricReader, AggregationType } from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { metrics } from '@opentelemetry/api';

const SERVICE_NAME = 'order-service';
const OTLP_METRICS_ENDPOINT =
  process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || 'http://localhost:4318/v1/metrics';

// A saga (order creation -> CONFIRMED/CANCELLED) is a whole business
// transaction spanning several async hops, not a single request/
// response — minutes, not milliseconds, is the right scale to bucket at.
const SAGA_DURATION_BUCKETS_SECONDS = [0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 20, 30, 60];
// Prometheus client libraries' own long-standing default HTTP latency
// buckets — same as gateway's, reused for the same reason (Dashboard 2:
// Service Health needs comparable per-service HTTP latency).
const HTTP_LATENCY_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

// Exported so server.ts/worker.ts can call .shutdown() on it during
// graceful shutdown — that's what flushes any counters/histograms
// recorded since the last periodic export (every 5s) instead of losing
// that last sliver on exit.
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
      instrumentName: 'saga_duration_seconds',
      aggregation: {
        type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
        options: { boundaries: SAGA_DURATION_BUCKETS_SECONDS },
      },
    },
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
