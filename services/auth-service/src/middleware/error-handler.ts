import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/app-error.js';

// http-errors (what body-parser's PayloadTooLargeError etc. are built
// on) sets `expose: true` specifically to mark "this status/message is
// safe to hand back to the client" — distinct from an arbitrary thrown
// error, which might carry a `statusCode`-shaped property by accident
// but was never vetted as client-safe. Verified live that without this
// check, a >100kb request body got body-parser's correct 413 discarded
// and reported as a generic 500 instead, since PayloadTooLargeError
// isn't an instanceof this app's own AppError.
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

  // Unrecognized errors: log the full stack server-side for debugging,
  // but never leak internals (stack traces, driver error messages, etc.)
  // to the client. req.log is always set by the request-id middleware.
  req.log.error({ err }, 'unhandled error');
  res.status(500).json({ error: 'InternalServerError', message: 'Something went wrong' });
}
