import { Request, Response, NextFunction } from 'express';
import { meter } from '../config/metrics.js';

// Same RED-metrics pattern as gateway's identical middleware — request
// rate and error rate are derived from this counter via PromQL
// (sum(rate(http_requests_total{status=~"5.."}[5m]))), latency
// distribution from the histogram. Dashboard 2 (Service Health) reads
// this uniformly across every service, gateway included.
const httpRequestsTotal = meter.createCounter('http_requests_total', {
  description: 'Total HTTP requests handled',
});
const httpRequestDuration = meter.createHistogram('http_request_duration_seconds', {
  description: 'HTTP request duration in seconds',
  unit: 's',
});

// Collapses ID-shaped path segments (cuid2 order IDs) down to a fixed
// placeholder — verified live that without this, every unique order ID
// became its own `route` label value, an unbounded-cardinality trap.
// See gateway's identical helper for the full rationale.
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
