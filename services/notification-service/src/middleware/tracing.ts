import { Request, Response, NextFunction } from 'express';
import { context, trace, propagation, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { tracer } from '../config/tracing.js';

// Every incoming request gets its own span automatically — see
// order-service's identical-in-spirit middleware for the full rationale
// (extract() is what makes this a child of the caller's span rather than
// always a fresh root).
export function tracingMiddleware(req: Request, res: Response, next: NextFunction): void {
  const parentContext = propagation.extract(context.active(), req.headers);

  const span = tracer.startSpan(
    `${req.method} ${req.path}`,
    {
      kind: SpanKind.SERVER,
      attributes: {
        'http.method': req.method,
        'http.route': req.path,
        'request.id': req.requestId,
      },
    },
    parentContext
  );

  context.with(trace.setSpan(parentContext, span), () => {
    res.on('finish', () => {
      span.setAttribute('http.status_code', res.statusCode);
      if (res.statusCode >= 500) {
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      span.end();
    });
    next();
  });
}
