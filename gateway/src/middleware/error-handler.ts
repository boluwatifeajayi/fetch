import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/app-error.js';

// http-errors sets `expose: true` specifically to mark "this status/
// message is safe to hand back to the client" — distinct from an
// arbitrary thrown error that might carry a `statusCode`-shaped
// property by accident but was never vetted as client-safe. See
// auth-service's identical-in-spirit error-handler.ts for the full
// rationale (a real bug caught live: without this, a library error with
// its own correct 4xx status got discarded and reported as a generic
// 500 instead).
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

  // req.log is always set by the request-id middleware, which runs before
  // every route — no fallback to console.error needed.
  req.log.error({ err }, 'unhandled error');
  res.status(500).json({ error: 'InternalServerError', message: 'Something went wrong' });
}
