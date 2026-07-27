import { prisma } from '../repositories/user.repository.js';

export interface HealthStatus {
  status: string;
  service: string;
  timestamp: string;
  uptime: number;
}

export interface DependencyCheck {
  status: 'UP' | 'DOWN';
  // Whether this specific dependency being DOWN should flip overall
  // readiness to DOWN — not every check is (e.g. restaurant-service's
  // Redis cache fails open by design), so this is explicit per-check
  // rather than inferred from which dependencies happen to exist.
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
// bound — distinct from liveness (is the process alive) and readiness
// (are today's dependencies reachable): this answers "has this process
// finished its own one-time boot sequence," the signal a container
// orchestrator's startupProbe gates on before it starts liveness/
// readiness probing at all.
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
  service: 'auth-service',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'auth-service',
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

export async function checkReadiness(): Promise<ReadinessStatus> {
  if (shuttingDown) {
    return {
      status: 'DOWN',
      service: 'auth-service',
      timestamp: new Date().toISOString(),
      checks: {},
    };
  }

  const checks = { postgres: await checkPostgres() };
  const allUp = Object.values(checks).every((c) => !c.critical || c.status === 'UP');
  return {
    status: allUp ? 'UP' : 'DOWN',
    service: 'auth-service',
    timestamp: new Date().toISOString(),
    checks,
  };
}
