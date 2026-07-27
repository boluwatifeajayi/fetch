// The worker half of the API/worker split: owns the one piece of async
// work notification-service does — consuming order lifecycle events
// (order.created/confirmed/cancelled) and dispatching notifications in
// reaction. A genuinely separate process/container from server.ts's
// HTTP API, so either can be deployed, restarted, or scaled
// independently — a flood of RabbitMQ events here never slows down the
// API's POST /notifications endpoint.
//
// Must run before any code that might create a span/metric — this
// process's own TracerProvider/MeterProvider, distinct from server.ts's
// (see config/tracing-worker.ts).
import './src/config/tracing-worker.js';
import './src/config/metrics-worker.js';
import { config } from './src/config/index.js';
import { logger } from './src/config/logger.js';
import { initConsumer } from './src/events/consumer.js';
import { markStarted } from './src/services/worker-health.service.js';
import workerApp from './src/worker-app.js';

logger.info('notification-worker process starting');

initConsumer();

workerApp.listen(config.workerPort, () => {
  logger.info({ port: config.workerPort }, 'notification-worker health server listening');
  markStarted();
});
