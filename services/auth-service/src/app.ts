import express, { Express } from 'express';
import cors from 'cors';
import healthRoutes from './routes/health.routes.js';
import authRoutes from './routes/auth.routes.js';
import { requestId } from './middleware/request-id.js';
import { errorHandler } from './middleware/error-handler.js';

const app: Express = express();

app.use(cors());
app.use(requestId);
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
app.use(express.json());

// Routes
app.use('/health', healthRoutes);
app.use('/auth', authRoutes);

// Global Error Handler — must be registered after all routes.
app.use(errorHandler);

export default app;
