import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import healthRoutes from './routes/health.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import { corsOptions } from './config/cors-options.js';
import { requestId } from './middleware/request-id.js';
import { tracingMiddleware } from './middleware/tracing.js';
import { metricsMiddleware } from './middleware/metrics.js';
import { errorHandler } from './middleware/error-handler.js';

const app: Express = express();

app.use(helmet());
// Before cors(): a rejected CORS request skips straight to error-
// handling middleware, bypassing everything after it — see gateway's
// identical-in-spirit app.ts for the full rationale (errorHandler
// assumes req.log always exists; verified live that it doesn't unless
// requestId has already run).
app.use(requestId);
app.use(cors(corsOptions));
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
app.use(express.json({ limit: '100kb' }));

// Routes
app.use('/health', healthRoutes);
app.use('/notifications', notificationRoutes);

// Global Error Handler — must be registered after all routes.
app.use(errorHandler);

export default app;
