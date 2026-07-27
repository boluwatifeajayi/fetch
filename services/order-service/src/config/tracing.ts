// Sets up the OpenTelemetry SDK — see gateway/src/config/tracing.ts for
// the full rationale (OTLP/HTTP exporter to the Collector, hand-rolled
// spans instead of auto-instrumentation because this codebase runs real
// ESM). Not shared code with gateway/notification-service (separate
// package), same convention, same underlying Collector.
//
// Must be the first import in every entrypoint this service has —
// server.ts *and* outbox-publisher.ts. They're genuinely separate OS
// processes (see src/outbox/poller.ts), so each needs its own
// TracerProvider registered before anything else in that process runs.
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { trace, propagation } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const SERVICE_NAME = 'order-service';
const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces';

// Exported so server.ts/worker.ts can call .shutdown() on it during
// graceful shutdown — that's what actually flushes any spans still
// sitting in the BatchSpanProcessor's buffer (it batches on a timer, not
// immediately per-span) instead of dropping them when the process exits.
export const tracerProvider = new NodeTracerProvider({
  resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
  spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: OTLP_ENDPOINT }))],
});
tracerProvider.register();

// The W3C traceparent/tracestate header format — what carries trace
// context across both HTTP (gateway -> order-service) and, hand-carried
// through AMQP message headers instead of HTTP headers, across RabbitMQ.
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

export const tracer = trace.getTracer(SERVICE_NAME);
