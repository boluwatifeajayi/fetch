import { randomUUID } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { redisClient } from '../config/redis.js';
import { logger } from '../config/logger.js';
import { meter } from '../config/metrics.js';

const rateLimitRejectedTotal = meter.createCounter('rate_limit_rejected_total', {
  description: 'Requests rejected with 429 for exceeding their rate limit policy',
});
// Distinct from rejected — this is "the limiter itself couldn't run" (a
// Redis outage), not "the limiter ran and said no." An operator staring
// at a dashboard needs to tell those two apart: one means clients are
// being throttled as designed, the other means throttling isn't
// happening at all right now.
const rateLimiterFailOpenTotal = meter.createCounter('rate_limiter_fail_open_total', {
  description: 'Requests let through without a rate-limit check because Redis was unavailable',
});

interface RateLimitRule {
  name: string;
  method?: string;
  pattern: RegExp;
  limit: number;
  windowSeconds: number;
}

// Matched top-to-bottom, first match wins — most specific routes first,
// a catch-all last. Realistic rather than one global number: auth
// endpoints are brute-force targets and get the tightest limit, order
// creation is a write with real downstream cost (kicks off the whole
// saga) and sits in the middle, everything else gets a generous default.
const RULES: RateLimitRule[] = [
  { name: 'auth-write', method: 'POST', pattern: /^\/auth\/(login|signup)\/?$/, limit: 10, windowSeconds: 60 },
  { name: 'orders-write', method: 'POST', pattern: /^\/orders\/?$/, limit: 20, windowSeconds: 60 },
  { name: 'default', pattern: /.*/, limit: 100, windowSeconds: 60 },
];

function matchRule(req: Request): RateLimitRule {
  for (const rule of RULES) {
    if (rule.method && rule.method !== req.method) continue;
    if (rule.pattern.test(req.path)) return rule;
  }
  // Unreachable in practice — RULES always ends with an unconditional
  // catch-all — but keeps this function total rather than
  // `RateLimitRule | undefined`.
  return RULES[RULES.length - 1];
}

// Sliding-window log: every accepted request is a member of a Redis
// sorted set, scored by its own timestamp. Each check first evicts
// anything older than the window, then counts what's left — unlike a
// fixed-window counter, there's no reset-boundary edge where a client
// can burst 2x the limit by timing requests around the boundary.
//
// Runs as a single Lua script (EVAL), not separate ZREMRANGEBYSCORE /
// ZCARD / ZADD calls, so the whole check-and-increment is atomic — two
// concurrent requests from the same client can't both read "count = 4"
// under a limit of 5 and both get admitted, pushing the real count to 6.
const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window_ms)
local count = redis.call('ZCARD', key)

if count < limit then
  redis.call('ZADD', key, now, member)
  redis.call('PEXPIRE', key, window_ms)
  return 1
else
  return 0
end
`;

// IP is fine for this project (per the design brief) — a real
// authenticated system would key on user ID or API key instead, since
// IP is shared by everyone behind the same NAT and spoofable without a
// trusted upstream proxy setting X-Forwarded-For. No trust-proxy
// configuration here: the gateway is the first hop in this deployment
// (nothing sits in front of it), so req.ip is the real peer address.
function clientId(req: Request): string {
  return req.ip ?? 'unknown';
}

export async function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const rule = matchRule(req);
  const key = `ratelimit:${rule.name}:${clientId(req)}`;
  const now = Date.now();
  const windowMs = rule.windowSeconds * 1000;
  // ZADD members must be unique within the set — two requests landing in
  // the same millisecond would otherwise collide and only count once.
  const member = `${now}-${randomUUID()}`;

  let allowed: boolean;
  try {
    const result = await redisClient.eval(SLIDING_WINDOW_SCRIPT, 1, key, now, windowMs, rule.limit, member);
    allowed = result === 1;
  } catch (err) {
    // Fail open: a rate limiter that takes the whole gateway down when
    // its own backing store hiccups is worse than no rate limiter at
    // all. Logged at warn (not error) since this is an expected,
    // handled degradation, not a bug — but the metric is what actually
    // lets an operator notice, since a log line alone is easy to miss
    // in a busy stream.
    rateLimiterFailOpenTotal.add(1, { rule: rule.name });
    logger.warn({ err: (err as Error).message, rule: rule.name }, 'rate limiter: Redis unavailable, failing open');
    next();
    return;
  }

  if (allowed) {
    next();
    return;
  }

  rateLimitRejectedTotal.add(1, { rule: rule.name });
  res.setHeader('Retry-After', String(rule.windowSeconds));
  res.status(429).json({
    error: 'TooManyRequests',
    message: `Rate limit exceeded (${rule.limit} requests per ${rule.windowSeconds}s for ${rule.name})`,
  });
}
