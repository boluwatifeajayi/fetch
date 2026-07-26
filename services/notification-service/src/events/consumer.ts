import amqp, { Channel, ConsumeMessage, RecoveringChannelModel } from 'amqplib';
import { logger } from '../config/logger.js';
import { dispatchNotification } from '../services/notification.service.js';
import { parseOrderCreated } from './order-created.parser.js';
import { validateEvent } from './schema-validator.js';

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
// Shared by every service in the saga (order, payment, driver-matching,
// notification) — one topic exchange, routing keys namespaced by
// aggregate (order.*, payment.*, driver.*).
const EXCHANGE = 'saga-events';
const QUEUE = 'notification-service.order-events';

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

  channel.consume(queue, (msg) => {
    if (msg) handleMessage(msg, channel);
  });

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
    log.error({ orderId: event.orderId, routingKey, err: (err as Error).message }, 'failed to process order event');
    channel.nack(msg, false, false);
  }
}

export function initConsumer(): void {
  amqp
    .connect(RABBITMQ_URL, { recovery: true })
    .then(async (model) => {
      logger.info({ url: RABBITMQ_URL }, 'connected to RabbitMQ');
      await setupConsumer(model);

      model.on('connect', () => {
        logger.info('RabbitMQ reconnected, re-establishing consumer');
        setupConsumer(model).catch((err) =>
          logger.error({ err: (err as Error).message }, 'failed to re-establish RabbitMQ consumer after reconnect')
        );
      });
      model.on('disconnect', (err: Error) => {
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
