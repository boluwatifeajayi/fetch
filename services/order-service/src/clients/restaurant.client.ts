import { config } from '../config/index.js';

// Dedicated client module for calls to restaurant-service — the pattern
// every future inter-service HTTP call should follow, rather than
// inlining fetch() calls inside order.service.ts.
//
// TODO(phase 2): this is the first real inter-service call in the system.
// Right now, if restaurant-service is down or slow, the whole order fails
// (see order.service.ts). A production-grade version would add retries
// with backoff and a circuit breaker so a restaurant-service blip doesn't
// take down order creation entirely — deliberately out of scope for
// Phase 1 (HTTP-only, synchronous, no resilience patterns yet).

export interface MenuItemAvailability {
  id: string;
  is_available: boolean;
  price: string;
}

export async function getMenuItemAvailability(
  menuItemId: string,
  requestId: string
): Promise<MenuItemAvailability | null> {
  const response = await fetch(
    `${config.restaurantServiceUrl}/menu-items/${menuItemId}/availability`,
    { headers: { 'X-Request-ID': requestId } }
  );

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(
      `restaurant-service returned ${response.status} checking availability for menu item ${menuItemId}`
    );
  }

  return (await response.json()) as MenuItemAvailability;
}
