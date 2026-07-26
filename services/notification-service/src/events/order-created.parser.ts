// Version-aware parsing for order.created — the notification-service
// equivalent of payment-service's app/core/event_versioning.py. Not
// shared code (different runtime), same convention: one parser per
// (event type, version), dispatched by schemaVersion, producing a
// single normalized shape the rest of the consumer works with. Nothing
// downstream of parseOrderCreated() needs to know which version arrived.

export interface NormalizedOrderCreated {
  orderId: string;
  userId: string;
  restaurantId?: string;
  amount: string;
  currency: string;
  schemaVersion: number;
}

// v1's order.created never carried a currency at all — every v1 event
// was implicitly USD. This is the one place that assumption is written
// down, instead of it being an unstated fact baked into call sites.
const V1_DEFAULT_CURRENCY = 'USD';

function parseV1(event: Record<string, unknown>): NormalizedOrderCreated {
  const { orderId, userId, restaurantId, totalAmount } = event;
  if (typeof orderId !== 'string' || typeof userId !== 'string' || typeof totalAmount !== 'string') {
    throw new Error('order.created v1 missing required field(s): orderId, userId, totalAmount');
  }
  return {
    orderId,
    userId,
    restaurantId: typeof restaurantId === 'string' ? restaurantId : undefined,
    amount: totalAmount,
    currency: V1_DEFAULT_CURRENCY,
    schemaVersion: 1,
  };
}

function parseV2(event: Record<string, unknown>): NormalizedOrderCreated {
  // v2's intentional change: totalAmount (a bare string) becomes a
  // structured `amount` object with an explicit currency.
  const { orderId, userId, restaurantId, amount } = event;
  if (typeof orderId !== 'string' || typeof userId !== 'string' || typeof amount !== 'object' || amount === null) {
    throw new Error("order.created v2 missing required field(s): orderId, userId, amount");
  }
  const { value, currency } = amount as Record<string, unknown>;
  if (typeof value !== 'string' || typeof currency !== 'string' || !currency) {
    throw new Error("order.created v2 'amount' must be { value: string, currency: string }");
  }
  return {
    orderId,
    userId,
    restaurantId: typeof restaurantId === 'string' ? restaurantId : undefined,
    amount: value,
    currency,
    schemaVersion: 2,
  };
}

const PARSERS: Record<number, (event: Record<string, unknown>) => NormalizedOrderCreated> = {
  1: parseV1,
  2: parseV2,
};

/** Missing schemaVersion is treated as 1 — every event in this system has
 * carried the field since it was introduced, but a version-naive
 * producer somewhere is exactly the kind of thing this should degrade
 * gracefully for rather than crash on. */
export function parseOrderCreated(event: Record<string, unknown>): NormalizedOrderCreated {
  const schemaVersion = typeof event.schemaVersion === 'number' ? event.schemaVersion : 1;
  const parser = PARSERS[schemaVersion];
  if (!parser) {
    throw new Error(`order.created: unsupported schemaVersion ${schemaVersion} (supported: ${Object.keys(PARSERS).join(', ')})`);
  }
  return parser(event);
}
