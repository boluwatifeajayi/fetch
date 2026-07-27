import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/app-error.js';

// http-errors sets `expose: true` specifically to mark "this status/
// message is safe to hand back to the client" — see auth-service's
// identical-in-spirit error-handler.ts for the full rationale (a real
// bug caught live: without this, body-parser's PayloadTooLargeError got
// discarded and reported as a generic 500 instead of its correct 413).
function isExposableHttpError(err: unknown): err is { statusCode: number; message: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { expose?: unknown }).expose === true &&
    typeof (err as { statusCode?: unknown }).statusCode === 'number'
  );
}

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

  if (isExposableHttpError(err)) {
    req.log.warn({ err }, 'client error');
    res.status(err.statusCode).json({ error: 'ClientError', message: err.message });
    return;
  }

  req.log.error({ err }, 'unhandled error');
  res.status(500).json({ error: 'InternalServerError', message: 'Something went wrong' });
}
