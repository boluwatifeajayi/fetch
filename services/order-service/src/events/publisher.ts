import { randomUUID } from 'node:crypto';
import amqp, { Channel, RecoveringChannelModel } from 'amqplib';
import { context, propagation, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { logger } from '../config/logger.js';
import { validateEvent } from './schema-validator.js';
import { tracer } from '../config/tracing-worker.js';
import { meter } from '../config/metrics-worker.js';
import { config } from '../config/index.js';

// Generic "how many events are actually moving through this system"
// counter, for Dashboard 3 (Messaging) — see payment-service's
// events_published_total for the full rationale. Safe to import
// config/metrics-worker.js's pre-bound meter directly here (unlike
// schema-validator.ts): publisher.ts only ever loads in the worker
// process now (this module is only ever exercised in reaction to a
// consumed saga event — see consumer.ts) — see poller.ts's own,
// separate events_published_total for the outbox's publishes, which
// share this same process's meter but a distinct counter instance.
const eventsPublishedTotal = meter.createCounter('events_published_total', {
  description: 'Events successfully published to RabbitMQ',
});

const RABBITMQ_URL = config.rabbitmqUrl;
// Shared by every service in the saga (order, payment, driver-matching,
// notification) — one topic exchange, routing keys namespaced by
// aggregate (order.*, payment.*, driver.*).
export const EXCHANGE = 'saga-events';

// Which service produced an event, and the shape version of its payload.
// Consumers' poison-message diagnostics (see payment-service's
// app/core/poison.py) use `producer` to attribute failures to the
// service that emitted the bad event, not the one that choked on it —
// and `schemaVersion` is reserved for payload-shape migrations later.
const PRODUCER = 'order-service';
const SCHEMA_VERSION = 1;

let channel: Channel | null = null;
let connectionModel: RecoveringChannelModel | null = null;

// Readiness check for /health/ready — mirrors the same `channel !== null`
// signal publish() already gates on above, exported rather than
// duplicated so health.service.ts can't drift out of sync with it.
export function isRabbitMQConnected(): boolean {
  return channel !== null;
}

// Called during graceful shutdown. No consumer to cancel here — this
// module only ever publishes — so closing the connection once any
// in-flight publish() calls have returned (they're synchronous from the
// caller's perspective, so by the time shutdown.ts awaits this there's
// nothing left in-flight) is the whole story.
export async function closeMessaging(): Promise<void> {
  channel = null;
  if (connectionModel) {
    await connectionModel.close();
    connectionModel = null;
  }
}

async function setupChannel(model: RecoveringChannelModel): Promise<void> {
  const ch = await model.createChannel();
  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  channel = ch;
  logger.info({ exchange: EXCHANGE }, 'RabbitMQ channel ready for publishing');
}

// Messaging is a side effect of order creation, not a dependency of it —
// connecting happens in the background and never blocks server startup.
// amqplib's built-in recovery (exponential backoff + jitter, the same
// idea as fetchWithRetry) handles reconnects automatically; the 'connect'
// event only fires on *re*-connects, so the initial channel setup has to
// happen right after connect() resolves, not inside that handler.
export function initMessaging(): void {
  amqp
    .connect(RABBITMQ_URL, { recovery: true })
    .then(async (model) => {
      logger.info({ url: RABBITMQ_URL }, 'connected to RabbitMQ');
      connectionModel = model;
      await setupChannel(model);

      model.on('connect', () => {
        logger.info('RabbitMQ reconnected, re-establishing channel');
        setupChannel(model).catch((err) =>
          logger.error({ err: (err as Error).message }, 'failed to re-establish RabbitMQ channel after reconnect')
        );
      });
      model.on('disconnect', (err: Error) => {
        channel = null;
        logger.warn({ err: err?.message }, 'RabbitMQ disconnected — publishing will be skipped until reconnected');
      });
      model.on('reconnect-failed', (err: Error) => {
        logger.error({ err: err?.message }, 'RabbitMQ gave up reconnecting');
      });
      // Node's EventEmitter throws (crashing the whole process) if an
      // 'error' event has no listener — verified live: this connection
      // crashed silently overnight on an "Unexpected close" with no
      // handler here, and tsx watch doesn't respawn on a crash, only on
      // file changes, so it just stayed dead. 'disconnect' above already
      // covers the reconnect story; this only exists to stop the event
      // itself from taking the process down.
      model.on('error', (err: Error) => {
        logger.warn({ err: err?.message }, 'RabbitMQ connection error');
      });
    })
    .catch((err) => {
      logger.warn(
        { err: (err as Error).message },
        'initial RabbitMQ connection failed — saga events will be skipped until connected'
      );
    });
}

// Fire-and-forget by design: never throws, so a RabbitMQ blip can never
// fail the caller (whether that's order creation itself, or a saga step
// reacting to another service's event). Every publish***  function below
// is a thin, typed wrapper around this.
//
// Every event gets a fresh, globally unique eventId — distinct from
// requestId (which identifies the customer request that *caused* this
// event, and can span several events). eventId is what a consumer checks
// against its own processed_events table to tell "genuinely new event"
// apart from "RabbitMQ redelivered this because my ack didn't land" —
// at-least-once delivery means the same eventId can legitimately arrive
// more than once.
function publish(routingKey: string, orderId: string, payload: object, requestId: string): void {
  const eventId = randomUUID();
  if (!channel) {
    logger.warn({ routingKey, orderId, eventId }, 'RabbitMQ not connected, skipping publish');
    return;
  }
  const body = { ...payload, eventId, producer: PRODUCER, schemaVersion: SCHEMA_VERSION };
  try {
    validateEvent(routingKey, SCHEMA_VERSION, body);
  } catch (err) {
    // Fail fast: an event that doesn't match its own contract is never
    // published. A bug in this service, not a transient RabbitMQ issue —
    // logged at error level, unlike the warn used for connectivity
    // failures below.
    logger.error({ routingKey, orderId, eventId, err: (err as Error).message }, `refusing to publish ${routingKey}`);
    return;
  }

  // Unlike order.created (published later, from a different process, by
  // the outbox-publisher — see poller.ts), this runs synchronously
  // inside whatever handler called it, which already has a live active
  // span (the consumer span that reacted to driver.assigned/
  // payment.refunded — see consumer.ts). This span becomes its child,
  // and its own context is what gets injected into the outgoing message
  // headers for the next consumer downstream.
  const span = tracer.startSpan(`publish ${routingKey}`, {
    kind: SpanKind.PRODUCER,
    attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination': routingKey, 'event.id': eventId },
  });
  try {
    const headers: Record<string, string> = { 'x-request-id': requestId };
    propagation.inject(trace.setSpan(context.active(), span), headers);
    channel.publish(EXCHANGE, routingKey, Buffer.from(JSON.stringify(body)), {
      contentType: 'application/json',
      persistent: true,
      headers,
    });
    eventsPublishedTotal.add(1, { routing_key: routingKey });
    logger.info({ routingKey, orderId, eventId, requestId }, `published ${routingKey}`);
  } catch (err) {
    span.recordException(err as Error);
    span.setStatus({ code: SpanStatusCode.ERROR });
    logger.warn({ routingKey, orderId, eventId, err: (err as Error).message }, `failed to publish ${routingKey}`);
  } finally {
    span.end();
  }
}

// order.created is no longer published from here — it's written to the
// outbox_events table in the same Postgres transaction as the order
// itself (see order.repository.ts / order.service.ts) and published by
// the separate outbox-publisher process (src/outbox/). Kept this
// module's publish() helper and EXCHANGE constant for order.confirmed/
// order.cancelled below, which react to saga events rather than being
// part of the initial request-handling write path.

export interface OrderConfirmedEvent {
  orderId: string;
  userId: string;
  requestId: string;
}

// Published once payment succeeded AND a driver was assigned — the
// saga's happy-path end state.
export function publishOrderConfirmed(event: OrderConfirmedEvent): void {
  publish('order.confirmed', event.orderId, event, event.requestId);
}

export interface OrderCancelledEvent {
  orderId: string;
  userId: string;
  requestId: string;
  reason: string;
}

// Published once the compensating refund has completed — the saga's
// failure-path end state.
export function publishOrderCancelled(event: OrderCancelledEvent): void {
  publish('order.cancelled', event.orderId, event, event.requestId);
}
