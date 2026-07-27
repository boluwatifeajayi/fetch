import { Request, Response, NextFunction } from 'express';
import { meter } from '../config/metrics.js';

// Same RED-metrics pattern as gateway's identical middleware — see
// order-service's config/metrics.ts note on this: no custom histogram
// view is needed here specifically, since notification-service's HTTP
// surface (POST /notifications, /health) is expected sub-second like
// everything else, and this service's MeterProvider (config/metrics.ts)
// doesn't currently define one — added below to fix that.
const httpRequestsTotal = meter.createCounter('http_requests_total', {
  description: 'Total HTTP requests handled',
});
const httpRequestDuration = meter.createHistogram('http_request_duration_seconds', {
  description: 'HTTP request duration in seconds',
  unit: 's',
});

// Collapses ID-shaped path segments down to a fixed placeholder — see
// gateway's identical helper for the full rationale.
function normalizeRoute(path: string): string {
  return path
    .split('/')
    .map((segment) => (/^[a-zA-Z0-9_-]{15,}$/.test(segment) ? ':id' : segment))
    .join('/');
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationSeconds = Number(process.hrtime.bigint() - start) / 1e9;
    const attributes = { method: req.method, route: normalizeRoute(req.path), status: String(res.statusCode) };
    httpRequestsTotal.add(1, attributes);
    httpRequestDuration.record(durationSeconds, attributes);
  });
  next();
}
