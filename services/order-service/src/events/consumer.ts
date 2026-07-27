import { randomUUID } from 'node:crypto';
import amqp, { Channel, ConsumeMessage, RecoveringChannelModel } from 'amqplib';
import type { Prisma } from '@prisma/client';
import { context, propagation, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { logger } from '../config/logger.js';
import { EXCHANGE } from './publisher.js';
import { publishOrderConfirmed, publishOrderCancelled } from './publisher.js';
import * as orderService from '../services/order.service.js';
import { InboxRepository } from '../repositories/inbox.repository.js';
import { validateEvent } from './schema-validator.js';
import { tracer } from '../config/tracing-worker.js';
import { meter } from '../config/metrics-worker.js';
import { config } from '../config/index.js';

const RABBITMQ_URL = config.rabbitmqUrl;
const QUEUE = 'order-service.saga-events';
const inboxRepository = new InboxRepository();

let connectionModel: RecoveringChannelModel | null = null;
let consumerChannel: Channel | null = null;
let consumerTag: string | null = null;
let inFlightCount = 0;

const eventsConsumedTotal = meter.createCounter('events_consumed_total', {
  description: 'Events received by this consumer',
});
// order-service also has the inbox pattern (see repositories/
// inbox.repository.ts) but never got this counter when payment-service
// did in the metrics phase — added now for Dashboard 3 parity, same
// meaning: a redelivery recognized and skipped, not reprocessed.
const inboxDuplicatesPreventedTotal = meter.createCounter('inbox_duplicates_prevented_total', {
  description: 'Redeliveries recognized and skipped by the inbox',
});

// order-service is both a publisher (order.created) and, for the saga,
// a consumer too: it reacts to the two events that end the saga either
// way — driver.assigned (happy path -> CONFIRMED) and payment.refunded
// (failure path, after the compensating refund -> CANCELLED).
async function setupConsumer(model: RecoveringChannelModel): Promise<void> {
  const channel: Channel = await model.createChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  const { queue } = await channel.assertQueue(QUEUE, { durable: true });
  await channel.bindQueue(queue, EXCHANGE, 'driver.assigned');
  await channel.bindQueue(queue, EXCHANGE, 'payment.refunded');

  consumerChannel = channel;
  const { consumerTag: tag } = await channel.consume(queue, (msg) => {
    if (msg) {
      inFlightCount++;
      handleMessage(msg, channel).finally(() => {
        inFlightCount--;
      });
    }
  });
  consumerTag = tag;

  logger.info({ exchange: EXCHANGE, queue }, 'consuming saga events from RabbitMQ');
}

// Called during graceful shutdown: channel.cancel() stops new
// deliveries on this channel without disrupting a handleMessage()
// callback already in flight, so the in-flight-counter drain below
// only ever has to wait for handlers that were already running, never
// a growing set. Bounded by a timeout since a stuck handler (e.g. a
// hung DB query) shouldn't block the process from exiting forever.
export async function closeConsumer(): Promise<void> {
  if (consumerChannel && consumerTag) {
    await consumerChannel.cancel(consumerTag);
  }

  const drainDeadline = Date.now() + 5000;
  while (inFlightCount > 0 && Date.now() < drainDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  if (connectionModel) {
    await connectionModel.close();
    connectionModel = null;
  }
}

async function handleMessage(msg: ConsumeMessage, channel: Channel): Promise<void> {
  const routingKey = msg.fields.routingKey;
  let event: { orderId: string; userId?: string; requestId: string; reason?: string; eventId?: string };
  try {
    event = JSON.parse(msg.content.toString());
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'failed to parse saga event, dropping');
    channel.nack(msg, false, false);
    return;
  }

  const requestId = (msg.properties.headers?.['x-request-id'] as string | undefined) || event.requestId;
  const log = logger.child({ requestId });
  // Every publisher in this system sets eventId; fall back to a fresh
  // one only for a message that somehow arrived without it, so a
  // missing eventId can never crash processing — only skip
  // deduplication for that one message.
  const eventId = event.eventId || randomUUID();

  // The publisher's span (see publisher.ts / poller.ts) is what put a
  // traceparent on this message's headers — extracting it here and
  // starting this span as its child is what keeps this one continuous
  // trace across the async gap RabbitMQ sits in, rather than starting a
  // brand new disconnected trace for every consumed message.
  const parentContext = propagation.extract(context.active(), msg.properties.headers ?? {});
  const span = tracer.startSpan(
    `process ${routingKey}`,
    { kind: SpanKind.CONSUMER, attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination': routingKey, 'event.id': eventId } },
    parentContext
  );

  await context.with(trace.setSpan(parentContext, span), async () => {
    eventsConsumedTotal.add(1, { routing_key: routingKey });
    try {
      const outcome = await inboxRepository.claim(eventId, routingKey, event as unknown as Prisma.InputJsonValue);
      if (outcome === 'duplicate') {
        inboxDuplicatesPreventedTotal.add(1, { routing_key: routingKey });
        log.info({ orderId: event.orderId, routingKey, eventId }, 'event already processed, skipping (idempotent)');
        channel.ack(msg);
        return;
      }

      // Defense-in-depth: validates against the shared JSON Schema
      // contract, independent of whatever this handler goes on to assume
      // about the event's shape — in case another producer bypasses its
      // own validation or an older service is still running. Deliberately
      // after inboxRepository.claim() above, not before: a contract
      // violation still needs to leave an inbox row behind (see
      // inboxRepository.fail() in the catch block below), the same lesson
      // learned validating order.created's schema version in payment-service.
      const schemaVersion = ((event as Record<string, unknown>).schemaVersion as number | undefined) ?? 1;
      validateEvent(routingKey, schemaVersion, event);

      if (routingKey === 'driver.assigned') {
        log.info({ orderId: event.orderId }, 'driver assigned — confirming order');
        const order = await orderService.updateOrderStatus(event.orderId, 'CONFIRMED');
        publishOrderConfirmed({ orderId: order.id, userId: order.userId, requestId });
      } else if (routingKey === 'payment.refunded') {
        log.info({ orderId: event.orderId }, 'payment refunded — cancelling order');
        const order = await orderService.updateOrderStatus(event.orderId, 'CANCELLED');
        publishOrderCancelled({
          orderId: order.id,
          userId: order.userId,
          requestId,
          reason: event.reason || 'driver assignment failed, payment refunded',
        });
      } else {
        log.warn({ routingKey }, 'unhandled saga event routing key');
      }
      await inboxRepository.complete(eventId);
      channel.ack(msg);
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      log.error(
        { orderId: event.orderId, routingKey, eventId, err: (err as Error).message },
        'failed to process saga event'
      );
      await inboxRepository.fail(eventId, (err as Error).message);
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
      connectionModel = model;
      await setupConsumer(model);
      model.on('connect', () => {
        logger.info('RabbitMQ reconnected, re-establishing saga consumer');
        setupConsumer(model).catch((err) =>
          logger.error({ err: (err as Error).message }, 'failed to re-establish saga consumer after reconnect')
        );
      });
      model.on('disconnect', (err: Error) => {
        logger.warn({ err: err?.message }, 'RabbitMQ disconnected — saga events will queue up until reconnected');
      });
      // Node's EventEmitter throws (crashing the process) if an 'error'
      // event has no listener — see publisher.ts's identical handler for
      // the live crash this was verified against.
      model.on('error', (err: Error) => {
        logger.warn({ err: err?.message }, 'RabbitMQ connection error');
      });
    })
    .catch((err) => {
      logger.warn(
        { err: (err as Error).message },
        'initial RabbitMQ connection failed — saga events will not be consumed until connected'
      );
    });
}
