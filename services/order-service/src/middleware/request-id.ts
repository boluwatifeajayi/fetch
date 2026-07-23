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

// Reads the X-Request-ID the gateway set (and forwarded), or generates one
// if this service is hit directly — so a single request can be traced
// across every service it touches by grepping one ID.
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const id = (req.headers['x-request-id'] as string | undefined) || randomUUID();
  req.headers['x-request-id'] = id;
  req.requestId = id;
  req.log = logger.child({ requestId: id });
  res.setHeader('X-Request-ID', id);
  next();
}
