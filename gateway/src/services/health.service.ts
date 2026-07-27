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
  service: 'gateway',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'gateway',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

// The gateway owns no database/queue/cache of its own — it's a pure
// HTTP proxy — so it has no dependency to ping. Readiness is
// deliberately still its own endpoint (uniform shape across every
// service for orchestration tooling to probe the same 3 paths
// everywhere), it just always reports UP with an empty checks map
// rather than reflecting downstream services' health: each proxied
// service already exposes its own readiness independently, and folding
// their state into the gateway's would conflate "can the gateway itself
// serve traffic" with "is the whole system healthy."
export const checkReadiness = (): ReadinessStatus => ({
  status: shuttingDown ? 'DOWN' : 'UP',
  service: 'gateway',
  timestamp: new Date().toISOString(),
  checks: {},
});
