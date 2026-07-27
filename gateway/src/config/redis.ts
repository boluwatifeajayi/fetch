import Redis from 'ioredis';
import { config } from './index.js';
import { logger } from './logger.js';

// The rate limiter's whole point is to stay out of the request's
// critical path when Redis is unhappy — two settings make that true:
//
// enableOfflineQueue: false — ioredis's default behavior queues commands
// in memory while disconnected and replays them on reconnect, which
// means a command issued during an outage just hangs (silently) instead
// of failing. That's exactly backwards for fail-open: rate-limit.ts
// needs the command to reject immediately so it can let the request
// through and log the degraded state, not wait around for Redis to come
// back.
//
// maxRetriesPerRequest: 1 — bounds how long a single in-flight command
// blocks before giving up, so a slow/half-open connection can't stall a
// request either.
export const redisClient = new Redis(config.redisUrl, {
  connectTimeout: 1000,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  // Keeps trying to reconnect in the background indefinitely (returning
  // null here would make ioredis give up entirely) — this is what makes
  // rate limiting resume on its own once Redis comes back, no restart
  // needed.
  retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
});

// Required — ioredis (like Node's EventEmitter generally) throws if an
// 'error' event has no listener, which would crash the whole gateway on
// the very first connection blip. Every command-level failure is also
// handled explicitly in rate-limit.ts's own try/catch, so this handler
// only needs to log, not react.
redisClient.on('error', (err) => {
  logger.warn({ err: err.message }, 'redis (rate limiter) connection error');
});

redisClient.on('connect', () => {
  logger.info({ url: config.redisUrl }, 'redis (rate limiter) connected');
});
