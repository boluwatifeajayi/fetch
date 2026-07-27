// Default import + destructure for the runtime value (Prisma.Decimal is used
// below) — see order.repository.ts for why plain named imports break under
// real ESM with this Prisma version.
import pkg from '@prisma/client';
const { Prisma } = pkg;
import type { OrderStatus } from '@prisma/client';
import type { Logger } from 'pino';
import { randomUUID } from 'node:crypto';
import { createId } from '@paralleldrive/cuid2';
import { context, propagation } from '@opentelemetry/api';
import { OrderRepository } from '../repositories/order.repository.js';
import * as restaurantClient from '../clients/restaurant.client.js';
import { ForbiddenError, NotFoundError, OrderRejectedError } from '../errors/app-error.js';
import { assertValidTransition } from './order-status.state-machine.js';
import { validateEvent } from '../events/schema-validator.js';
import { meter } from '../config/metrics.js';

const orderRepository = new OrderRepository();

// Business metrics (Step 3): the counters a product/ops team would
// actually watch, not infra internals. Success/cancellation rate are
// deliberately NOT their own metric — a rate is never stored directly in
// this system, only computed as a ratio over raw counters (e.g.
// orders_confirmed_total / orders_created_total in PromQL). Storing a
// pre-computed rate would go stale the moment it's read; a query over
// counters never does.
const ordersCreatedTotal = meter.createCounter('orders_created_total', {
  description: 'Orders successfully created',
});
const ordersConfirmedTotal = meter.createCounter('orders_confirmed_total', {
  description: 'Orders that reached CONFIRMED',
});
const ordersCancelledTotal = meter.createCounter('orders_cancelled_total', {
  description: 'Orders that reached CANCELLED',
});
// The saga's actual end-to-end duration: order creation to CONFIRMED/
// CANCELLED, spanning every hop (payment, driver matching) in between —
// not any single request's latency.
const sagaDurationSeconds = meter.createHistogram('saga_duration_seconds', {
  description: 'Time from order creation to CONFIRMED or CANCELLED',
  unit: 's',
});

export interface CreateOrderItemInput {
  menuItemId: string;
  // restaurant-service's availability endpoint is deliberately minimal
  // (id, is_available, price only) so it can't confirm an item's name.
  // The display name comes from the client's own view of the menu instead;
  // only price and availability get re-verified server-side here, since
  // those are what actually affect money and order validity.
  name: string;
  quantity: number;
}

export async function createOrder(
  userId: string,
  restaurantId: string,
  items: CreateOrderItemInput[],
  requestId: string,
  log: Logger
) {
  // The one real inter-service HTTP call in Phase 1. If restaurant-service
  // is unreachable, getMenuItemAvailability rejects and this whole order
  // creation fails — see clients/restaurant.client.ts for why (no
  // retries/circuit breaker yet, by design, for Phase 1). Forwarding
  // requestId here is what lets this one order-creation trace through
  // restaurant-service's logs too, not just order-service's.
  log.info({ restaurantId, itemCount: items.length }, 'checking menu item availability with restaurant-service');
  const checks = await Promise.all(
    items.map(async (item) => ({
      item,
      availability: await restaurantClient.getMenuItemAvailability(item.menuItemId, requestId, log),
    }))
  );

  const unavailable = checks.filter(
    ({ availability }) => availability === null || !availability.is_available
  );
  if (unavailable.length > 0) {
    const ids = unavailable.map(({ item }) => item.menuItemId).join(', ');
    throw new OrderRejectedError(
      `Order rejected: the following menu items are unavailable: ${ids}`
    );
  }

  let totalAmount = new Prisma.Decimal(0);
  const orderItems = checks.map(({ item, availability }) => {
    const priceSnapshot = new Prisma.Decimal(availability!.price);
    totalAmount = totalAmount.add(priceSnapshot.mul(item.quantity));
    return {
      menuItemId: item.menuItemId,
      nameSnapshot: item.name,
      priceSnapshot,
      quantity: item.quantity,
    };
  });

  // Pre-generated, not left to Order's @default(cuid()) — the outbox
  // event's payload needs the order's id *before* the insert happens,
  // since both rows are written in the same transaction below.
  const orderId = createId();
  const eventId = randomUUID();
  // schemaVersion 2: totalAmount (a bare string, implicitly USD) became
  // a structured amount object with an explicit currency — see
  // payment-service's app/core/event_versioning.py, the consumer that
  // actually cares about this distinction. v1 is still accepted there
  // (and by notification-service) for backward compatibility, but this
  // producer only ever emits v2 going forward.
  const outboxPayload = {
    orderId,
    userId,
    restaurantId,
    amount: { value: totalAmount.toString(), currency: 'USD' },
    requestId,
    eventId,
    producer: 'order-service',
    schemaVersion: 2,
  };

  // Fail fast: validate against the shared contract before this event
  // is ever durably recorded, let alone published — an outbox row that
  // doesn't match its own schema would just sit there failing forever
  // once poller.ts revalidates it too (see poller.ts). This should
  // never actually trip in practice (the payload above is built from
  // known-good, already-validated inputs), but if it ever does, that's
  // a real bug in this function, not bad client input — the whole order
  // creation request is rejected rather than silently persisting a
  // doomed event.
  validateEvent('order.created', outboxPayload.schemaVersion, outboxPayload);

  // Captured now, not published now: this HTTP request's span will be
  // long finished by the time the outbox-publisher process actually
  // sends this event, possibly seconds later in a different OS process —
  // there's no live context left to inject from at that point. Stored on
  // the row itself (traceContext, NOT inside payload — see that field's
  // doc comment in schema.prisma) so poller.ts can reconstruct which
  // trace this event belongs to and keep the chain unbroken across the
  // async gap.
  const traceContext: Record<string, string> = {};
  propagation.inject(context.active(), traceContext);

  // Transactional outbox: the Order/OrderItem rows and the OutboxEvent
  // row commit together or not at all — see order.repository.ts. No
  // direct RabbitMQ publish here anymore; a separate outbox-publisher
  // process (src/outbox/) polls for unpublished rows and sends them.
  // That's what makes "the order exists" and "the event announcing it
  // will eventually be published" impossible to get out of sync, even
  // if RabbitMQ is completely unreachable at the moment of creation.
  const order = await orderRepository.create(
    { id: orderId, userId, restaurantId, totalAmount, items: orderItems },
    { eventId, routingKey: 'order.created', payload: outboxPayload, requestId, traceContext }
  );
  ordersCreatedTotal.add(1);
  log.info(
    { orderId: order.id, totalAmount: totalAmount.toString(), eventId },
    'order created, outbox event recorded in the same transaction'
  );

  return order;
}

export async function getOrderById(id: string, requesterId: string) {
  const order = await orderRepository.findById(id);
  if (!order) {
    throw new NotFoundError(`Order ${id} not found`);
  }
  if (order.userId !== requesterId) {
    throw new ForbiddenError('You do not have permission to view this order');
  }
  return order;
}

export async function listOrdersForUser(userId: string) {
  return orderRepository.findByUserId(userId);
}

export async function updateOrderStatus(id: string, newStatus: OrderStatus) {
  const order = await orderRepository.findById(id);
  if (!order) {
    throw new NotFoundError(`Order ${id} not found`);
  }
  // TODO(phase 2): restrict this to the restaurant/driver/admin role that's
  // allowed to make this specific transition, once a role model exists.
  // Phase 1 only requires *some* valid token (see requireAuth on the route).
  assertValidTransition(order.status, newStatus);
  const updated = await orderRepository.updateStatus(id, newStatus);

  // The single point every path to CONFIRMED/CANCELLED passes through,
  // regardless of which saga event triggered it (see events/
  // consumer.ts) — so this is where the saga's end gets measured against
  // its start (order.createdAt), not duplicated per call site.
  if (newStatus === 'CONFIRMED') {
    ordersConfirmedTotal.add(1);
    sagaDurationSeconds.record((Date.now() - order.createdAt.getTime()) / 1000, { outcome: 'confirmed' });
  } else if (newStatus === 'CANCELLED') {
    ordersCancelledTotal.add(1);
    sagaDurationSeconds.record((Date.now() - order.createdAt.getTime()) / 1000, { outcome: 'cancelled' });
  }

  return updated;
}
