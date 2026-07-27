import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

// DATABASE_URL has no default on purpose — unlike gateway's config
// (which owns no database), a missing or empty connection string here
// would otherwise surface as a confusing Prisma error on the first
// query rather than a clear startup failure naming the actual problem.
const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required').regex(/^postgres(ql)?:\/\//, {
    message: 'DATABASE_URL must be a postgres:// or postgresql:// connection string',
  }),
  JWT_PRIVATE_KEY_PATH: z.string().default('./keys/private.pem'),
  JWT_PUBLIC_KEY_PATH: z.string().default('./keys/public.pem'),
  JWT_EXPIRES_IN: z
    .string()
    .regex(/^\d+[smhd]$/, 'JWT_EXPIRES_IN must look like "15m", "1h", "7d", etc.')
    .default('15m'),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
});

function readKey(keyPath: string, label: string): string {
  const resolved = path.resolve(keyPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`${label} not found at ${resolved}. See README.md for how to generate the RS256 key pair.`);
  }
  return fs.readFileSync(resolved, 'utf8');
}

// One formatted failure path for every kind of startup misconfiguration
// — a bad/missing env var (zod) or a missing key file (readKey) both end
// up as the same "here's exactly what's wrong" message and process.exit,
// rather than one throwing an uncaught stack trace and the other
// printing a structured error.
function loadConfig() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error('[auth-service] Invalid environment configuration:');
    for (const issue of result.error.issues) {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }
  const env = result.data;

  try {
    const privateKey = readKey(env.JWT_PRIVATE_KEY_PATH, 'JWT private key');
    const publicKey = readKey(env.JWT_PUBLIC_KEY_PATH, 'JWT public key');
    return {
      port: env.PORT,
      nodeEnv: env.NODE_ENV,
      databaseUrl: env.DATABASE_URL,
      corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()),
      jwt: {
        privateKey,
        publicKey,
        // RS256 (asymmetric) over HS256: the private key never leaves
        // this service, so every other service can verify tokens with
        // only the public key and can never forge one. HS256 would
        // require sharing one secret with every verifying service, and
        // any of them leaking it would let that service mint valid
        // tokens for all the others.
        algorithm: 'RS256' as const,
        expiresIn: env.JWT_EXPIRES_IN,
      },
    };
  } catch (err) {
    console.error(`[auth-service] Invalid environment configuration:\n  - ${(err as Error).message}`);
    process.exit(1);
  }
}

export const config = loadConfig();
