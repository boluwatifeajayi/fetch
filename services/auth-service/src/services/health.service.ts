export interface HealthStatus {
  status: string;
  service: string;
  timestamp: string;
  uptime: number;
}

export const checkHealth = async (): Promise<HealthStatus> => {
  return {
    status: 'UP',
    service: 'auth-service',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  };
};
