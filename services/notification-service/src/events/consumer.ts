import amqp, { Channel, ConsumeMessage, RecoveringChannelModel } from 'amqplib';
import { logger } from '../config/logger.js';
import { dispatchNotification } from '../services/notification.service.js';

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
const EXCHANGE = 'orders';
const QUEUE = 'notification-service.order-events';

// Same reasoning as order-service's publisher: this is a background
// worker, not something the HTTP server depends on to come up. amqplib's
// built-in recovery (exponential backoff + jitter) handles reconnects;
// the 'connect' event only fires on *re*-connects, so the initial
// queue/consumer setup happens right after connect() resolves.
async function setupConsumer(model: RecoveringChannelModel): Promise<void> {
  const channel: Channel = await model.createChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  const { queue } = await channel.assertQueue(QUEUE, { durable: true });
  await channel.bindQueue(queue, EXCHANGE, 'order.created');

  channel.consume(queue, (msg) => {
    if (msg) handleMessage(msg, channel);
  });

  logger.info({ exchange: EXCHANGE, queue }, 'consuming order.created events from RabbitMQ');
}

function handleMessage(msg: ConsumeMessage, channel: Channel): void {
  let event: { orderId: string; userId: string; restaurantId: string; totalAmount: string; requestId: string };
  try {
    event = JSON.parse(msg.content.toString());
  } catch (err) {
    // Malformed message — will never parse successfully no matter how
    // many times we retry it, so drop it rather than requeue forever.
    logger.error({ err: (err as Error).message }, 'failed to parse order.created message, dropping');
    channel.nack(msg, false, false);
    return;
  }

  // The same requestId the customer's original "place order" request
  // got at the gateway rides along in the message headers — this is what
  // lets a trace continue across the async boundary, not just synchronous
  // HTTP calls.
  const requestId = (msg.properties.headers?.['x-request-id'] as string | undefined) || event.requestId;
  const log = logger.child({ requestId });

  try {
    log.info({ orderId: event.orderId }, 'received order.created event');
    dispatchNotification(
      {
        userId: event.userId,
        type: 'ORDER_PLACED',
        channel: 'email',
        payload: { orderId: event.orderId, restaurantId: event.restaurantId, totalAmount: event.totalAmount },
      },
      log
    );
    channel.ack(msg);
  } catch (err) {
    log.error({ orderId: event.orderId, err: (err as Error).message }, 'failed to process order.created event');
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
        logger.warn({ err: err?.message }, 'RabbitMQ disconnected — order.created events will queue up until reconnected');
      });
      model.on('reconnect-failed', (err: Error) => {
        logger.error({ err: err?.message }, 'RabbitMQ gave up reconnecting');
      });
    })
    .catch((err) => {
      logger.warn(
        { err: (err as Error).message },
        'initial RabbitMQ connection failed — order.created events will not be consumed until connected'
      );
    });
}
