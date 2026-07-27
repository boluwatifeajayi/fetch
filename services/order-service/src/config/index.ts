import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

// DATABASE_URL and RABBITMQ_URL have no defaults on purpose — a missing
// or malformed one would otherwise surface as a confusing Prisma/amqplib
// error the first time something needs it (possibly deep into the
// outbox-publisher's background retry loop) rather than a clear failure
// naming the actual problem at startup.
const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3003),
  // The worker process (worker.ts) has no business HTTP surface — this
  // is just where its own /health/* routes listen, a separate port
  // since it's a genuinely separate container/process from the API.
  WORKER_PORT: z.coerce.number().int().positive().default(3013),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required').regex(/^postgres(ql)?:\/\//, {
    message: 'DATABASE_URL must be a postgres:// or postgresql:// connection string',
  }),
  RABBITMQ_URL: z.string().min(1, 'RABBITMQ_URL is required').regex(/^amqps?:\/\//, {
    message: 'RABBITMQ_URL must be an amqp:// or amqps:// connection string',
  }),
  AUTH_SERVICE_URL: z.string().url().default('http://localhost:3001'),
  RESTAURANT_SERVICE_URL: z.string().url().default('http://localhost:3002'),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
});

function loadConfig() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error('[order-service] Invalid environment configuration:');
    for (const issue of result.error.issues) {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }
  const env = result.data;
  return {
    port: env.PORT,
    workerPort: env.WORKER_PORT,
    nodeEnv: env.NODE_ENV,
    databaseUrl: env.DATABASE_URL,
    rabbitmqUrl: env.RABBITMQ_URL,
    authServiceUrl: env.AUTH_SERVICE_URL,
    restaurantServiceUrl: env.RESTAURANT_SERVICE_URL,
    corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()),
  };
}

export const config = loadConfig();
