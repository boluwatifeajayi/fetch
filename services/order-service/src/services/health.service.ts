import { prisma } from '../repositories/order.repository.js';
import { isRabbitMQConnected } from '../events/publisher.js';

export interface HealthStatus {
  status: string;
  service: string;
  timestamp: string;
  uptime: number;
}

export interface DependencyCheck {
  status: 'UP' | 'DOWN';
  // Whether this specific dependency being DOWN should flip overall
  // readiness to DOWN — see the `checkRabbitMQ` comment below for why
  // this one is true despite the Outbox pattern's own resilience.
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

export function markStarted(): void {
  appStarted = true;
}

export const checkLiveness = (): HealthStatus => ({
  status: 'UP',
  service: 'order-service',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'order-service',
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

// Marked critical, even though the Outbox pattern means order creation
// itself survives a broker outage (rows just queue up in outbox_events —
// see the Outbox section in the README): "not ready" pulls this instance
// out of the load balancer, which is a reasonable response to "I can't
// publish or consume saga events right now" even if the write path
// underneath still technically works.
function checkRabbitMQ(): DependencyCheck {
  return isRabbitMQConnected()
    ? { status: 'UP', critical: true }
    : { status: 'DOWN', critical: true, error: 'not connected' };
}

export async function checkReadiness(): Promise<ReadinessStatus> {
  const checks = {
    postgres: await checkPostgres(),
    rabbitmq: checkRabbitMQ(),
  };
  const allUp = Object.values(checks).every((c) => !c.critical || c.status === 'UP');
  return {
    status: allUp ? 'UP' : 'DOWN',
    service: 'order-service',
    timestamp: new Date().toISOString(),
    checks,
  };
}
