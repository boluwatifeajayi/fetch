import pino from 'pino';

// base replaces pino's default {pid, hostname} entirely — we want every
// log line tagged with the service name instead, so the same requestId
// can be grepped across every service's logs and lined up by "service".
export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  base: { service: 'notification-service' },
  messageKey: 'message',
  formatters: {
    level: (label) => ({ level: label }),
  },
});
