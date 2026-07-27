import { Router, Request as ExpressRequest } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { context, propagation } from '@opentelemetry/api';
import { config } from '../config/index.js';

const router = Router();

// One entry per downstream service: the gateway's only job is routing
// these paths to the right host, so this table is the whole gateway.
const services = [
  { path: '/auth', target: config.services.auth, name: 'auth-service' },
  { path: '/restaurants', target: config.services.restaurant, name: 'restaurant-service' },
  { path: '/orders', target: config.services.order, name: 'order-service' },
  { path: '/drivers', target: config.services.driver, name: 'driver-matching-service' },
  // Same service as /drivers above — driver-matching-service mounts
  // assignments on its own top-level router (prefix /assignments, not
  // nested under /drivers), so the gateway needs its own entry for it.
  { path: '/assignments', target: config.services.driver, name: 'driver-matching-service' },
  { path: '/payments', target: config.services.payment, name: 'payment-service' },
  { path: '/notifications', target: config.services.notification, name: 'notification-service' },
];

for (const { path, target, name } of services) {
  router.use(
    createProxyMiddleware({
      target,
      changeOrigin: true,
      // No Express path-mounting here (`router.use(path, ...)`) on purpose:
      // Express would strip the prefix from req.url before the proxy ever
      // sees it, so `/auth/signup` would forward as `/signup`. pathFilter
      // matches on the full original path but leaves it untouched, so
      // `/auth/signup` reaches auth-service as `/auth/signup`.
      pathFilter: path,
      on: {
        proxyReq: (proxyReq, req) => {
          (req as { _proxyStart?: number })._proxyStart = Date.now();
          // Explicit, on top of the header already being on req.headers
          // (which http-proxy-middleware would forward anyway) — this is
          // the one line that makes request-id propagation self-evident
          // here rather than an implicit side effect of header copying.
          proxyReq.setHeader('X-Request-ID', (req as ExpressRequest).requestId);

          // Injects the active span's context (set by tracingMiddleware,
          // still active here since AsyncLocalStorage-based context
          // propagates through the proxy library's async internals) as a
          // W3C traceparent header — this is what makes the downstream
          // service's root span a CHILD of this gateway request's span,
          // one continuous trace instead of two disconnected ones.
          const carrier: Record<string, string> = {};
          propagation.inject(context.active(), carrier);
          for (const [key, value] of Object.entries(carrier)) {
            proxyReq.setHeader(key, value);
          }
        },
        proxyRes: (proxyRes, req) => {
          const start = (req as { _proxyStart?: number })._proxyStart ?? Date.now();
          const duration = Date.now() - start;
          (req as ExpressRequest).log.info(
            { method: req.method, path: req.originalUrl || req.url, target: name, statusCode: proxyRes.statusCode, durationMs: duration },
            'proxied request'
          );
        },
        // Downstream service is down/unreachable (e.g. ECONNREFUSED).
        // Respond with a clean 503 instead of letting the raw Node error
        // (and its stack trace) reach the client.
        error: (err, req, res) => {
          (req as ExpressRequest).log.error(
            { method: req.method, path: req.url, target: name, err: err.message },
            'proxied request failed'
          );
          if ('writeHead' in res && !res.headersSent) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'ServiceUnavailable', message: `${name} is unavailable` }));
          }
        },
      },
    })
  );
}

export default router;
