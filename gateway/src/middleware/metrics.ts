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

// Collapses ID-shaped path segments (cuid2 order/driver IDs, UUIDs) down
// to a fixed placeholder — verified live that without this, every
// unique order ID became its own `route` label value (e.g.
// "/wowcu70ikx14qje1dep6h2nj"), which is an unbounded-cardinality trap
// for a metric that's supposed to have a handful of stable values. The
// gateway proxies everything through a wildcard pathFilter rather than
// real Express `:param` routes (see routes/proxy.routes.ts), so there's
// no req.route template to read here the way a normal Express app
// would — this regex heuristic is the practical substitute.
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
