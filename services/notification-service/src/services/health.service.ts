export interface HealthStatus {
  status: string;
  service: string;
  timestamp: string;
  uptime: number;
}

export interface ReadinessStatus {
  status: 'UP' | 'DOWN';
  service: string;
  timestamp: string;
  checks: Record<string, never>;
}

// Flipped once at the bottom of server.ts, after the HTTP listener is
// bound — see auth-service's identical-in-spirit health.service.ts for
// the full rationale (distinct from liveness/readiness).
let appStarted = false;
let shuttingDown = false;

export function markStarted(): void {
  appStarted = true;
}

export function markShuttingDown(): void {
  shuttingDown = true;
}

export const checkLiveness = (): HealthStatus => ({
  status: 'UP',
  service: 'notification-api',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'notification-api',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

// No dependency of its own anymore — the API's one route (POST
// /notifications) calls dispatchNotification() directly, which is pure
// in-process logic (no DB, no queue). RabbitMQ moved entirely to the
// worker (see worker.ts) along with the saga consumer that used to live
// here. Always UP with an empty checks map, same reasoning as gateway's
// identical-in-spirit health.service.ts.
export const checkReadiness = (): ReadinessStatus => ({
  status: shuttingDown ? 'DOWN' : 'UP',
  service: 'notification-api',
  timestamp: new Date().toISOString(),
  checks: {},
});
