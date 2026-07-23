import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { UnauthorizedError } from '../errors/app-error.js';
import { fetchWithRetry } from '../utils/retry.js';
import { logger } from '../config/logger.js';

export interface AuthenticatedUser {
  userId: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

let cachedPublicKey: string | null = null;

// Fetch auth-service's RS256 public key once, at startup, and cache it in
// memory. Every request after that verifies JWTs locally against this
// cached key — no per-request call back to auth-service.
//
// Retries with backoff so a container-startup race (this service coming
// up before auth-service is ready) resolves itself instead of crashing —
// still fails fast after exhausting retries, since a service that can't
// verify tokens shouldn't come up half-working.
export async function loadPublicKey(): Promise<void> {
  const response = await fetchWithRetry(
    `${config.authServiceUrl}/auth/public-key`,
    {},
    { retries: 3, timeoutMs: 2000, baseDelayMs: 200, log: logger }
  );
  if (!response.ok) {
    throw new Error(
      `Failed to fetch auth-service public key: ${response.status} ${response.statusText}`
    );
  }
  cachedPublicKey = await response.text();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(new UnauthorizedError('Missing or malformed Authorization header'));
    return;
  }

  if (!cachedPublicKey) {
    next(new UnauthorizedError('Auth verification is not ready yet'));
    return;
  }

  const token = header.slice('Bearer '.length);

  try {
    const payload = jwt.verify(token, cachedPublicKey, { algorithms: ['RS256'] }) as jwt.JwtPayload;
    if (!payload.userId || !payload.email) {
      next(new UnauthorizedError('Token payload missing required claims'));
      return;
    }
    req.user = { userId: payload.userId, email: payload.email };
    next();
  } catch {
    next(new UnauthorizedError('Invalid or expired token'));
  }
}
