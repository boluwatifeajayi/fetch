import { prisma } from '../repositories/order.repository.js';

export interface HealthStatus {
  status: string;
  service: string;
  timestamp: string;
  uptime: number;
}

export interface DependencyCheck {
  status: 'UP' | 'DOWN';
  critical: boolean;
  latencyMs?: number;
  error?: string;
}

export interface ReadinessStatus {
  status: 'UP' | 'DOWN';
  service: string;
  timestamp: string;
  checks: Record<string, DependencyCheck>;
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
  service: 'order-api',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'order-api',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

async function checkPostgres(): Promise<DependencyCheck> {
  const start = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'UP', critical: true, latencyMs: Date.now() - start };
  } catch (err) {
    return { status: 'DOWN', critical: true, error: err instanceof Error ? err.message : String(err) };
  }
}

// No RabbitMQ check here anymore — the API process no longer owns any
// RabbitMQ connection at all (see worker.ts): order creation writes
// straight to Postgres (order + outbox row, one transaction), and
// everything that ever touched the broker directly (the saga consumer,
// order.confirmed/cancelled publishing, the outbox publisher) moved to
// the worker. Postgres is this process's only real dependency now.
export async function checkReadiness(): Promise<ReadinessStatus> {
  if (shuttingDown) {
    return {
      status: 'DOWN',
      service: 'order-api',
      timestamp: new Date().toISOString(),
      checks: {},
    };
  }

  const checks = { postgres: await checkPostgres() };
  const allUp = Object.values(checks).every((c) => !c.critical || c.status === 'UP');
  return {
    status: allUp ? 'UP' : 'DOWN',
    service: 'order-api',
    timestamp: new Date().toISOString(),
    checks,
  };
}
