import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3006),
  // The worker process (worker.ts) has no business HTTP surface — this
  // is just where its own /health/* routes listen, a separate port
  // since it's a genuinely separate container/process from the API.
  WORKER_PORT: z.coerce.number().int().positive().default(3016),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  RABBITMQ_URL: z.string().min(1, 'RABBITMQ_URL is required').regex(/^amqps?:\/\//, {
    message: 'RABBITMQ_URL must be an amqp:// or amqps:// connection string',
  }),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
});

function loadConfig() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error('[notification-service] Invalid environment configuration:');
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
    rabbitmqUrl: env.RABBITMQ_URL,
    corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()),
  };
}

export const config = loadConfig();
