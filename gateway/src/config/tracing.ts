// Sets up the OpenTelemetry SDK: a TracerProvider exporting spans over
// OTLP/HTTP to the Collector (see infra/otel/otel-collector-config.yaml),
// tagged with this service's name as a resource attribute so Jaeger can
// tell "gateway" spans apart from "order-service" spans.
//
// Deliberately NOT using @opentelemetry/auto-instrumentations-node: that
// package monkey-patches require() to wrap http/express/pg — reliable
// under CommonJS, but this whole codebase runs as real ESM ("type":
// "module" everywhere), where require-patching auto-instrumentation is
// fragile and version-sensitive. Every span in this system (HTTP
// handlers, RabbitMQ publish/consume, the specific DB writes on the
// order-lifecycle path) is created explicitly instead — slower to wire
// up than flipping on auto-instrumentation, but it means every span in
// Jaeger corresponds to code you can actually go read, the same
// hand-rolled-over-black-box preference this codebase already applied to
// the retry/backoff helper.
//
// Must be the first import in every entrypoint (server.ts,
// outbox-publisher.ts) — the global TracerProvider needs to exist before
// any other module's top-level code might call trace.getTracer().
//
// Not shared code with order-service/notification-service's identical-
// in-spirit copies — same convention, separate per-service module,
// matching how config/logger.ts etc. are already duplicated per service
// in this system.
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { trace, propagation } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const SERVICE_NAME = 'gateway';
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

// The W3C traceparent/tracestate header format — what carries trace
// context across both HTTP (gateway -> order-service) and, hand-carried
// through AMQP message headers instead of HTTP headers, across RabbitMQ.
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

export const tracer = trace.getTracer(SERVICE_NAME);
