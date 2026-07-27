import { Request, Response, NextFunction } from 'express';
import { meter } from '../config/metrics.js';

// Counter: only ever increases — total requests handled, broken down by
// method/route/status so "how many 5xx on POST /orders" is a single
// query away.
const httpRequestsTotal = meter.createCounter('http_requests_total', {
  description: 'Total HTTP requests handled by the gateway',
});

// Histogram: a distribution, not a single number — p50/p95/p99 latency
// are derivable from this in Prometheus; an average alone would hide a
// slow tail.
const httpRequestDuration = meter.createHistogram('http_request_duration_seconds', {
  description: 'HTTP request duration in seconds',
  unit: 's',
});

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationSeconds = Number(process.hrtime.bigint() - start) / 1e9;
    const attributes = { method: req.method, route: req.path, status: String(res.statusCode) };
    httpRequestsTotal.add(1, attributes);
    httpRequestDuration.record(durationSeconds, attributes);
  });
  next();
}
