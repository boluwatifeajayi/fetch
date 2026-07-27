// Same setup as ./metrics.ts, for the worker process specifically —
// see config/tracing-worker.ts for why this needs its own MeterProvider
// and distinct service.name.
// Named imports, not default-import-then-destructure — see metrics.ts
// for why (verified live: fails under tsx specifically).
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { metrics } from '@opentelemetry/api';

const SERVICE_NAME = 'order-service-worker';
const OTLP_METRICS_ENDPOINT =
  process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || 'http://localhost:4318/v1/metrics';

// Exported so worker.ts can call .shutdown() on it during graceful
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
});
metrics.setGlobalMeterProvider(meterProvider);

export const meter = metrics.getMeter(SERVICE_NAME);
