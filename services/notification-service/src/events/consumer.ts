import amqp, { Channel, ConsumeMessage, RecoveringChannelModel } from 'amqplib';
import { context, propagation, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { logger } from '../config/logger.js';
import { dispatchNotification } from '../services/notification.service.js';
import { parseOrderCreated } from './order-created.parser.js';
import { validateEvent } from './schema-validator.js';
import { tracer } from '../config/tracing-worker.js';
import { meter } from '../config/metrics-worker.js';
import { config } from '../config/index.js';

const eventsConsumedTotal = meter.createCounter('events_consumed_total', {
  description: 'Events received by this consumer',
});

const RABBITMQ_URL = config.rabbitmqUrl;
// Shared by every service in the saga (order, payment, driver-matching,
// notification) — one topic exchange, routing keys namespaced by
// aggregate (order.*, payment.*, driver.*).
const EXCHANGE = 'saga-events';
const QUEUE = 'notification-service.order-events';

// Readiness check for /health/ready. Unlike order-service's publisher.ts
// (which already tracked a module-level `channel` for publish() to gate
// on), this consumer only ever held its channel inside setupConsumer's
// closure — this flag is new, flipped alongside the 'connect'/
// 'disconnect' handlers below.
let rabbitMQConnected = false;
let connectionModel: RecoveringChannelModel | null = null;
let consumerChannel: Channel | null = null;
let consumerTag: string | null = null;

export function isRabbitMQConnected(): boolean {
  return rabbitMQConnected;
}

// Same reasoning as order-service's own reconnect handling: amqplib's
// built-in recovery (exponential backoff + jitter) handles reconnects;
// the 'connect' event only fires on *re*-connects, so the initial
// queue/consumer setup happens right after connect() resolves.
async function setupConsumer(model: RecoveringChannelModel): Promise<void> {
  const channel: Channel = await model.createChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  const { queue } = await channel.assertQueue(QUEUE, { durable: true });
  await channel.bindQueue(queue, EXCHANGE, 'order.created');
  await channel.bindQueue(queue, EXCHANGE, 'order.confirmed');
  await channel.bindQueue(queue, EXCHANGE, 'order.cancelled');

  consumerChannel = channel;
  const { consumerTag: tag } = await channel.consume(queue, (msg) => {
    if (msg) handleMessage(msg, channel);
  });
  consumerTag = tag;

  logger.info({ exchange: EXCHANGE, queue }, 'consuming order lifecycle events from RabbitMQ');
}

interface OrderEvent {
  orderId: string;
  userId: string;
  restaurantId?: string;
  reason?: string;
  requestId: string;
  [key: string]: unknown;
}

function handleMessage(msg: ConsumeMessage, channel: Channel): void {
  let event: OrderEvent;
  try {
    event = JSON.parse(msg.content.toString());
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'failed to parse order event, dropping');
    channel.nack(msg, false, false);
    return;
  }

  const requestId = (msg.properties.headers?.['x-request-id'] as string | undefined) || event.requestId;
  const log = logger.child({ requestId });
  const routingKey = msg.fields.routingKey;

  // The publisher's span (order-service's outbox poller or publisher.ts)
  // is what put a traceparent on this message's headers — extracting it
  // here and starting this span as its child is what keeps this one
  // continuous trace across the async gap RabbitMQ sits in. This is the
  // last hop in the saga's trace: notification-service doesn't publish
  // anything further.
  const parentContext = propagation.extract(context.active(), msg.properties.headers ?? {});
  const span = tracer.startSpan(
    `process ${routingKey}`,
    { kind: SpanKind.CONSUMER, attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination': routingKey } },
    parentContext
  );

  context.with(trace.setSpan(parentContext, span), () => {
    eventsConsumedTotal.add(1, { routing_key: routingKey });
    try {
      log.info({ orderId: event.orderId, routingKey }, `received ${routingKey} event`);

      // Defense-in-depth: validates against the shared JSON Schema
      // contract before this service does anything with the event, in
      // case order-service's own pre-publish validation was bypassed or
      // an older producer is still running. This service has no DLQ/inbox
      // machinery (unlike payment-service) — a contract violation is
      // caught by the same catch block below as any other processing
      // failure and the message is dropped, not acted on.
      const schemaVersion = (event.schemaVersion as number | undefined) ?? 1;
      validateEvent(routingKey, schemaVersion, event);

      if (routingKey === 'order.created') {
        // order.created is versioned (see order-created.parser.ts) —
        // order.confirmed/order.cancelled below carry no amount, so they
        // never needed a version-aware parser in the first place.
        const parsed = parseOrderCreated(event);
        if (parsed.schemaVersion === 1) {
          log.warn(
            { orderId: parsed.orderId },
            'order.created v1 received — deprecated, producer should migrate to v2'
          );
        }
        log.info(
          { orderId: parsed.orderId, schemaVersion: parsed.schemaVersion, currency: parsed.currency },
          'order.created schema version'
        );
        dispatchNotification(
          {
            userId: parsed.userId,
            type: 'ORDER_PLACED',
            channel: 'email',
            payload: {
              orderId: parsed.orderId,
              restaurantId: parsed.restaurantId,
              totalAmount: parsed.amount,
              currency: parsed.currency,
            },
          },
          log
        );
      } else if (routingKey === 'order.confirmed') {
        dispatchNotification(
          {
            userId: event.userId,
            type: 'ORDER_CONFIRMED',
            channel: 'email',
            payload: { orderId: event.orderId },
          },
          log
        );
      } else if (routingKey === 'order.cancelled') {
        dispatchNotification(
          {
            userId: event.userId,
            type: 'ORDER_CANCELLED',
            channel: 'email',
            payload: { orderId: event.orderId, reason: event.reason },
          },
          log
        );
      } else {
        log.warn({ routingKey }, 'unhandled order event routing key');
      }
      channel.ack(msg);
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      log.error({ orderId: event.orderId, routingKey, err: (err as Error).message }, 'failed to process order event');
      channel.nack(msg, false, false);
    } finally {
      span.end();
    }
  });
}

export function initConsumer(): void {
  amqp
    .connect(RABBITMQ_URL, { recovery: true })
    .then(async (model) => {
      logger.info({ url: RABBITMQ_URL }, 'connected to RabbitMQ');
      connectionModel = model;
      await setupConsumer(model);
      rabbitMQConnected = true;

      model.on('connect', () => {
        logger.info('RabbitMQ reconnected, re-establishing consumer');
        setupConsumer(model)
          .then(() => {
            rabbitMQConnected = true;
          })
          .catch((err) =>
            logger.error({ err: (err as Error).message }, 'failed to re-establish RabbitMQ consumer after reconnect')
          );
      });
      model.on('disconnect', (err: Error) => {
        rabbitMQConnected = false;
        logger.warn({ err: err?.message }, 'RabbitMQ disconnected — order events will queue up until reconnected');
      });
      model.on('reconnect-failed', (err: Error) => {
        logger.error({ err: err?.message }, 'RabbitMQ gave up reconnecting');
      });
      // Node's EventEmitter throws (crashing the process) if an 'error'
      // event has no listener — verified live against order-service's
      // identical connections, one of which crashed silently overnight
      // from exactly this gap.
      model.on('error', (err: Error) => {
        logger.warn({ err: err?.message }, 'RabbitMQ connection error');
      });
    })
    .catch((err) => {
      logger.warn(
        { err: (err as Error).message },
        'initial RabbitMQ connection failed — order events will not be consumed until connected'
      );
    });
}

// Called during graceful shutdown. No in-flight drain loop needed here
// unlike order-service's consumer.ts: handleMessage() above is fully
// synchronous (dispatchNotification never awaits anything), so by the
// time channel.cancel() resolves, whatever message was mid-processing
// already ran to completion — there's no async gap for a message to be
// "in flight" across.
export async function closeConsumer(): Promise<void> {
  if (consumerChannel && consumerTag) {
    await consumerChannel.cancel(consumerTag);
  }
  rabbitMQConnected = false;
  if (connectionModel) {
    await connectionModel.close();
    connectionModel = null;
  }
}
