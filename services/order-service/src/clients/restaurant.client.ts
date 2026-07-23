import CircuitBreaker from 'opossum';
import type { Logger } from 'pino';
import { config } from '../config/index.js';
import { fetchWithRetry } from '../utils/retry.js';
import { ServiceUnavailableError } from '../errors/app-error.js';
import { logger } from '../config/logger.js';

// Dedicated client module for calls to restaurant-service — the pattern
// every future inter-service HTTP call should follow, rather than
// inlining fetch() calls inside order.service.ts.
//
// Two layers, in order: circuit breaker first, retry-with-timeout second.
// If restaurant-service is healthy, every call just passes straight
// through both. If it's failing, fetchWithRetry absorbs brief blips —
// but if failures keep piling up, the breaker trips and stops even
// attempting the network call at all, so a dead restaurant-service can't
// turn 10,000 concurrent orders into 10,000 x 4 retried requests hammering
// it (a "retry storm"). That's the whole point of putting the breaker
// outside the retry, not the other way around.

export interface MenuItemAvailability {
  id: string;
  is_available: boolean;
  price: string;
}

// The raw, breaker-protected operation. 404 is a valid outcome (item
// doesn't exist), not a failure — it must not count against the breaker,
// so it's returned as data rather than thrown.
async function checkAvailability(
  menuItemId: string,
  requestId: string,
  log: Logger | undefined
): Promise<{ status: number; body: MenuItemAvailability | null }> {
  const response = await fetchWithRetry(
    `${config.restaurantServiceUrl}/menu-items/${menuItemId}/availability`,
    { headers: { 'X-Request-ID': requestId } },
    { log }
  );

  if (response.status === 404) {
    return { status: 404, body: null };
  }
  if (!response.ok) {
    throw new Error(
      `restaurant-service returned ${response.status} checking availability for menu item ${menuItemId}`
    );
  }
  return { status: response.status, body: (await response.json()) as MenuItemAvailability };
}

// One breaker for the whole restaurant-service target, shared by every
// call this process makes — its failure count and open/closed state have
// to persist across requests, not get reset on every call.
const breaker = new CircuitBreaker(checkAvailability, {
  // Outer safety net only — fetchWithRetry already bounds each call to
  // ~2s per attempt (up to 4 attempts + backoff), well under this. This
  // just catches something unexpectedly hanging past that.
  timeout: 10000,
  errorThresholdPercentage: 50,
  // 30s in OPEN before allowing one HALF-OPEN probe through, per spec.
  resetTimeout: 30000,
  // Don't trip the breaker on a couple of unlucky requests — require a
  // minimum sample size before the error percentage means anything.
  volumeThreshold: 3,
  name: 'restaurant-service',
});

breaker.on('open', () =>
  logger.warn({ target: 'restaurant-service' }, 'circuit breaker OPEN — failing fast, no more network calls')
);
breaker.on('halfOpen', () =>
  logger.info({ target: 'restaurant-service' }, 'circuit breaker HALF-OPEN — probing with one request')
);
breaker.on('close', () =>
  logger.info({ target: 'restaurant-service' }, 'circuit breaker CLOSED — restaurant-service calls resumed')
);

export async function getMenuItemAvailability(
  menuItemId: string,
  requestId: string,
  log?: Logger
): Promise<MenuItemAvailability | null> {
  try {
    const result = await breaker.fire(menuItemId, requestId, log);
    return result.body;
  } catch (error) {
    // breaker.opened is true both when this call tripped the breaker and
    // when it was already open (fired without ever touching the network,
    // per opossum's fail-fast behavior) — either way, the caller should
    // see a clear "unavailable", not a generic failure.
    if (breaker.opened) {
      throw new ServiceUnavailableError('restaurant-service is currently unavailable (circuit open)');
    }
    throw error;
  }
}
