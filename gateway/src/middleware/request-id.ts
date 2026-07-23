import { randomUUID } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import pino from 'pino';
import { logger } from '../config/logger.js';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      log: pino.Logger;
    }
  }
}

// Must run before the proxy routes: it needs to land on req.headers so
// http-proxy-middleware forwards it downstream, letting one request be
// traced across every service it touches.
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const id = (req.headers['x-request-id'] as string | undefined) || randomUUID();
  req.headers['x-request-id'] = id;
  req.requestId = id;
  req.log = logger.child({ requestId: id });
  res.setHeader('X-Request-ID', id);
  next();
}
