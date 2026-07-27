import { isRabbitMQConnected } from '../events/consumer.js';

export interface HealthStatus {
  status: string;
  service: string;
  timestamp: string;
  uptime: number;
}

export interface DependencyCheck {
  status: 'UP' | 'DOWN';
  critical: boolean;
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
  service: 'notification-service',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'notification-service',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

// No database — notification-service is a pure consumer/dispatcher (see
// the service inventory in the Health Checks README section) — RabbitMQ
// is the only dependency worth checking.
export const checkReadiness = (): ReadinessStatus => {
  const checks: Record<string, DependencyCheck> = {
    rabbitmq: isRabbitMQConnected()
      ? { status: 'UP', critical: true }
      : { status: 'DOWN', critical: true, error: 'not connected' },
  };
  const allUp = Object.values(checks).every((c) => !c.critical || c.status === 'UP');
  return {
    status: allUp ? 'UP' : 'DOWN',
    service: 'notification-service',
    timestamp: new Date().toISOString(),
    checks,
  };
};
