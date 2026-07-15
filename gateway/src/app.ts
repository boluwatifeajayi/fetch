import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import healthRoutes from './routes/health.routes.js';
import proxyRoutes from './routes/proxy.routes.js';
import { requestId } from './middleware/request-id.js';
import { errorHandler } from './middleware/error-handler.js';

const app: Express = express();

app.use(helmet());
app.use(cors());
app.use(morgan('dev'));
app.use(requestId);

// No express.json() here: parsing the body would consume the request
// stream, and http-proxy-middleware needs that stream untouched to pipe
// it straight through to the downstream service.

// Routes
app.use('/health', healthRoutes);

// Proxy routes — the gateway itself owns no business logic. Every path
// below this line is just forwarded to the service that actually owns it.
app.use(proxyRoutes);

// Global Error Handler — must be registered after all routes.
app.use(errorHandler);

export default app;
