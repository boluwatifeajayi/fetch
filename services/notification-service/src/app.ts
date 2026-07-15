import express, { Express } from 'express';
import cors from 'cors';
import healthRoutes from './routes/health.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import { errorHandler } from './middleware/error-handler.js';

const app: Express = express();

app.use(cors());
app.use(express.json());

// Routes
app.use('/health', healthRoutes);
app.use('/notifications', notificationRoutes);

// Global Error Handler — must be registered after all routes.
app.use(errorHandler);

export default app;
