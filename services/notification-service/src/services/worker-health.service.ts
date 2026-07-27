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
  service: 'notification-worker',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

export const checkStartup = (): HealthStatus => ({
  status: appStarted ? 'UP' : 'STARTING',
  service: 'notification-worker',
  timestamp: new Date().toISOString(),
  uptime: process.uptime(),
});

// No database — same reasoning as the API's health.service.ts, just
// RabbitMQ moved here instead: this process's whole job is consuming
// order lifecycle events and dispatching notifications in reaction.
export const checkReadiness = (): ReadinessStatus => {
  if (shuttingDown) {
    return {
      status: 'DOWN',
      service: 'notification-worker',
      timestamp: new Date().toISOString(),
      checks: {},
    };
  }

  const checks: Record<string, DependencyCheck> = {
    rabbitmq: isRabbitMQConnected()
      ? { status: 'UP', critical: true }
      : { status: 'DOWN', critical: true, error: 'not connected' },
  };
  const allUp = Object.values(checks).every((c) => !c.critical || c.status === 'UP');
  return {
    status: allUp ? 'UP' : 'DOWN',
    service: 'notification-worker',
    timestamp: new Date().toISOString(),
    checks,
  };
};
