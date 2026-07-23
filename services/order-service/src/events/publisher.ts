import amqp, { Channel, RecoveringChannelModel } from 'amqplib';
import { logger } from '../config/logger.js';

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
const EXCHANGE = 'orders';

let channel: Channel | null = null;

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
    })
    .catch((err) => {
      logger.warn(
        { err: (err as Error).message },
        'initial RabbitMQ connection failed — order.created events will be skipped until connected'
      );
    });
}

export interface OrderCreatedEvent {
  orderId: string;
  userId: string;
  restaurantId: string;
  totalAmount: string;
  requestId: string;
}

// Fire-and-forget by design: never throws, so a RabbitMQ blip can never
// fail an order creation. Notification is explicitly not required for
// the customer-facing response — that's the whole point of this phase.
export function publishOrderCreated(event: OrderCreatedEvent): void {
  if (!channel) {
    logger.warn({ orderId: event.orderId }, 'RabbitMQ not connected, skipping order.created publish');
    return;
  }
  try {
    channel.publish(EXCHANGE, 'order.created', Buffer.from(JSON.stringify(event)), {
      contentType: 'application/json',
      persistent: true,
      headers: { 'x-request-id': event.requestId },
    });
    logger.info({ orderId: event.orderId, requestId: event.requestId }, 'published order.created');
  } catch (err) {
    logger.warn(
      { orderId: event.orderId, err: (err as Error).message },
      'failed to publish order.created'
    );
  }
}
