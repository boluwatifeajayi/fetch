import type { Logger } from 'pino';
import { config } from '../config/index.js';
import { fetchWithRetry } from '../utils/retry.js';

// Dedicated client module for calls to restaurant-service — the pattern
// every future inter-service HTTP call should follow, rather than
// inlining fetch() calls inside order.service.ts.
//
// This is the first real inter-service call in the system: a GET, so
// safe to retry blindly (no risk of double-creating anything). Bounded
// by a 2s per-attempt timeout and up to 3 retries with exponential
// backoff (100/200/400ms) — a brief restaurant-service blip or restart
// no longer fails the whole order.

export interface MenuItemAvailability {
  id: string;
  is_available: boolean;
  price: string;
}

export async function getMenuItemAvailability(
  menuItemId: string,
  requestId: string,
  log?: Logger
): Promise<MenuItemAvailability | null> {
  const response = await fetchWithRetry(
    `${config.restaurantServiceUrl}/menu-items/${menuItemId}/availability`,
    { headers: { 'X-Request-ID': requestId } },
    { log }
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
