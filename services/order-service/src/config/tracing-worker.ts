// Same setup as ./tracing.ts, for the worker process specifically — a
// genuinely separate OS process from the HTTP API (see worker.ts: it
// runs the outbox publisher AND the saga consumer together), so it
// needs its own TracerProvider, and a distinct service.name
// ("order-service-worker") so Jaeger shows it as its own node in the
// trace rather than merging its spans into "order-service"'s.
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { trace, propagation } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const SERVICE_NAME = 'order-service-worker';
const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces';

// Exported so worker.ts can call .shutdown() on it during graceful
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
