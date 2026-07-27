// Sets up the OpenTelemetry SDK — see order-service's identical-in-
// spirit config/tracing.ts for the full rationale. Not shared code
// (separate package), same convention, same underlying Collector.
//
// Must be the first import in server.ts.
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { trace, propagation } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const SERVICE_NAME = 'notification-service';
const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces';

// Exported so server.ts can call .shutdown() on it during graceful
// shutdown — that's what actually flushes any spans still sitting in
// the BatchSpanProcessor's buffer (it batches on a timer, not
// immediately per-span) instead of dropping them when the process exits.
export const tracerProvider = new NodeTracerProvider({
  resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
  spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: OTLP_ENDPOINT }))],
});
tracerProvider.register();
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

export const tracer = trace.getTracer(SERVICE_NAME);
