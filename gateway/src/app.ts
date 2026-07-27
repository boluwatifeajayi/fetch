import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import healthRoutes from './routes/health.routes.js';
import proxyRoutes from './routes/proxy.routes.js';
import { requestId } from './middleware/request-id.js';
import { tracingMiddleware } from './middleware/tracing.js';
import { metricsMiddleware } from './middleware/metrics.js';
import { rateLimitMiddleware } from './middleware/rate-limit.js';
import { errorHandler } from './middleware/error-handler.js';

const app: Express = express();

app.use(helmet());
app.use(cors());
// Structured JSON access log, replacing morgan — every line carries the
// same requestId every other service logs for this request.
app.use(requestId);
// After requestId (uses req.requestId), before the proxy routes (they
// inject this span's context into the outgoing request).
app.use(tracingMiddleware);
app.use(metricsMiddleware);
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    req.log.info(
      { method: req.method, path: req.originalUrl, statusCode: res.statusCode, durationMs: Date.now() - start },
      'request handled'
    );
  });
  next();
});

// No express.json() here: parsing the body would consume the request
// stream, and http-proxy-middleware needs that stream untouched to pipe
// it straight through to the downstream service.

// Routes
app.use('/health', healthRoutes);

// After health (orchestrators poll /health/live and /health/ready
// frequently — those must never be subject to throttling), before the
// proxy routes it's meant to guard.
app.use(rateLimitMiddleware);

// Proxy routes — the gateway itself owns no business logic. Every path
// below this line is just forwarded to the service that actually owns it.
app.use(proxyRoutes);

// Global Error Handler — must be registered after all routes.
app.use(errorHandler);

export default app;
