import { Request, Response, NextFunction } from 'express';
import { context, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { tracer } from '../config/tracing.js';

// Every incoming request gets its own root span automatically — no
// per-route code needed, which is what makes this "automatic" in the
// sense that matters (every request is traced, not just ones someone
// remembered to instrument). Must run after requestId (needs
// req.requestId) and before the proxy routes (they inject this span's
// context into the outgoing request so order-service's span becomes a
// child of it, not a new disconnected trace).
export function tracingMiddleware(req: Request, res: Response, next: NextFunction): void {
  const span = tracer.startSpan(`${req.method} ${req.path}`, {
    kind: SpanKind.SERVER,
    attributes: {
      'http.method': req.method,
      'http.route': req.path,
      'request.id': req.requestId,
    },
  });

  context.with(trace.setSpan(context.active(), span), () => {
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
