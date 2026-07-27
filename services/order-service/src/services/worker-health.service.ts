import { prisma } from '../repositories/outbox.repository.js';
import { isRabbitMQConnected } from '../events/publisher.js';
import { isOutboxRabbitMQConnected, isOutboxLoopRunning } from '../outbox/poller.js';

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
  service: 'order-worker',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'order-worker',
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

// Two independent RabbitMQ connections live in this one process — the
// saga consumer/publisher (driver.assigned/payment.refunded in,
// order.confirmed/cancelled out) and the outbox publisher (order.created
// out) — see worker.ts. Each is checked separately rather than
// collapsed into one "rabbitmq" boolean, since either can be down
// independently of the other.
function checkSagaRabbitMQ(): DependencyCheck {
  return isRabbitMQConnected()
    ? { status: 'UP', critical: true }
    : { status: 'DOWN', critical: true, error: 'not connected' };
}

function checkOutboxRabbitMQ(): DependencyCheck {
  return isOutboxRabbitMQConnected()
    ? { status: 'UP', critical: true }
    : { status: 'DOWN', critical: true, error: 'not connected' };
}

// Distinct from "is RabbitMQ connected" — this catches a stuck poll
// loop specifically (the setInterval callback silently stopped firing,
// e.g. an unhandled synchronous throw somewhere upstream of pollOnce's
// own try/catch), which a connection-state check alone would miss since
// the connection can stay open while the loop that uses it has died.
function checkOutboxLoop(): DependencyCheck {
  return isOutboxLoopRunning()
    ? { status: 'UP', critical: true }
    : { status: 'DOWN', critical: true, error: 'poll loop has not ticked recently' };
}

export async function checkReadiness(): Promise<ReadinessStatus> {
  if (shuttingDown) {
    return {
      status: 'DOWN',
      service: 'order-worker',
      timestamp: new Date().toISOString(),
      checks: {},
    };
  }

  const checks = {
    postgres: await checkPostgres(),
    saga_rabbitmq: checkSagaRabbitMQ(),
    outbox_rabbitmq: checkOutboxRabbitMQ(),
    outbox_loop: checkOutboxLoop(),
  };
  const allUp = Object.values(checks).every((c) => !c.critical || c.status === 'UP');
  return {
    status: allUp ? 'UP' : 'DOWN',
    service: 'order-worker',
    timestamp: new Date().toISOString(),
    checks,
  };
}
