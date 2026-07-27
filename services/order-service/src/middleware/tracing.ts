import { Request, Response, NextFunction } from 'express';
import { context, trace, propagation, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { tracer } from '../config/tracing.js';

// Every incoming request gets its own span automatically. Nothing
// extracts an incoming traceparent header on its own — req.headers is
// just data until something calls propagation.extract() on it — so this
// does that explicitly first, then starts the span as a child of
// whatever that produces (the gateway's span, if it sent one; a fresh
// root span otherwise, e.g. hitting this service directly for local
// dev/testing).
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
