import { Router } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { config } from '../config/index.js';

const router = Router();

// One entry per downstream service: the gateway's only job is routing
// these paths to the right host, so this table is the whole gateway.
const services = [
  { path: '/auth', target: config.services.auth, name: 'auth-service' },
  { path: '/restaurants', target: config.services.restaurant, name: 'restaurant-service' },
  { path: '/orders', target: config.services.order, name: 'order-service' },
  { path: '/drivers', target: config.services.driver, name: 'driver-matching-service' },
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
        proxyReq: (_proxyReq, req) => {
          (req as { _proxyStart?: number })._proxyStart = Date.now();
        },
        proxyRes: (proxyRes, req) => {
          const start = (req as { _proxyStart?: number })._proxyStart ?? Date.now();
          const duration = Date.now() - start;
          console.log(
            `[gateway] ${req.method} ${req.originalUrl || req.url} -> ${name} ${proxyRes.statusCode} ${duration}ms`
          );
        },
        // Downstream service is down/unreachable (e.g. ECONNREFUSED).
        // Respond with a clean 503 instead of letting the raw Node error
        // (and its stack trace) reach the client.
        error: (err, req, res) => {
          console.error(`[gateway] ${req.method} ${req.url} -> ${name} failed: ${err.message}`);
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
