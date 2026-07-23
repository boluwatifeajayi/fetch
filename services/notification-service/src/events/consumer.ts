import amqp, { Channel, ConsumeMessage, RecoveringChannelModel } from 'amqplib';
import { logger } from '../config/logger.js';
import { dispatchNotification } from '../services/notification.service.js';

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
  totalAmount?: string;
  reason?: string;
  requestId: string;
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

    if (routingKey === 'order.created') {
      dispatchNotification(
        {
          userId: event.userId,
          type: 'ORDER_PLACED',
          channel: 'email',
          payload: { orderId: event.orderId, restaurantId: event.restaurantId, totalAmount: event.totalAmount },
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
    })
    .catch((err) => {
      logger.warn(
        { err: (err as Error).message },
        'initial RabbitMQ connection failed — order events will not be consumed until connected'
      );
    });
}
