import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/app-error.js';

// Must be registered last, after all routes. Express recognizes it as an
// error handler by its 4-arg signature, so `next` must stay even though
// it's unused (removing it breaks that detection).
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.name, message: err.message });
    return;
  }

  // Unrecognized errors: log the full stack server-side for debugging,
  // but never leak internals (stack traces, driver error messages, etc.)
  // to the client. req.log is always set by the request-id middleware.
  req.log.error({ err }, 'unhandled error');
  res.status(500).json({ error: 'InternalServerError', message: 'Something went wrong' });
}
