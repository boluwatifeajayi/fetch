import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

// Every var here has a working local-dev default — none of gateway's
// own config is "secret" (it owns no database/credential of its own,
// see redis.ts/rate-limit.ts) — so nothing is REQUIRED. What matters is
// that anything explicitly SET is well-formed: a malformed PORT or a
// service URL that isn't a URL should fail loudly at startup, not surface
// as a confusing runtime error the first time something tries to use it.
const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  REDIS_URL: z.string().url().default('redis://localhost:6379/1'),
  AUTH_SERVICE_URL: z.string().url().default('http://localhost:3001'),
  RESTAURANT_SERVICE_URL: z.string().url().default('http://localhost:3002'),
  ORDER_SERVICE_URL: z.string().url().default('http://localhost:3003'),
  DRIVER_SERVICE_URL: z.string().url().default('http://localhost:3004'),
  PAYMENT_SERVICE_URL: z.string().url().default('http://localhost:3005'),
  NOTIFICATION_SERVICE_URL: z.string().url().default('http://localhost:3006'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().default('http://localhost:4318/v1/traces'),
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: z.string().url().default('http://localhost:4318/v1/metrics'),
  // Comma-separated list of origins allowed to make browser requests
  // through the gateway — see middleware/cors.ts. No real frontend ships
  // in this repo yet, so this defaults to the common local Vite dev-server
  // origin; set it to the real frontend's origin(s) in every other
  // environment.
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
});

// Fails fast and loud: a service that starts up "successfully" with a
// silently-defaulted or malformed value only fails later, opaquely, on
// whatever request first needed it — much harder to diagnose than a
// startup crash with the exact field and reason attached.
function loadEnv() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error('[gateway] Invalid environment configuration:');
    for (const issue of result.error.issues) {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }
  return result.data;
}

const env = loadEnv();

export const config = {
  port: env.PORT,
  nodeEnv: env.NODE_ENV,
  logLevel: env.LOG_LEVEL,
  redisUrl: env.REDIS_URL,
  corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()),
  otel: {
    tracesEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    metricsEndpoint: env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT,
  },
  services: {
    auth: env.AUTH_SERVICE_URL,
    restaurant: env.RESTAURANT_SERVICE_URL,
    order: env.ORDER_SERVICE_URL,
    driver: env.DRIVER_SERVICE_URL,
    payment: env.PAYMENT_SERVICE_URL,
    notification: env.NOTIFICATION_SERVICE_URL,
  },
};
