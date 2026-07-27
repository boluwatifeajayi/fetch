// The worker half of the API/worker split: owns every piece of async
// work order-service does, none of which is HTTP-triggered — the saga
// consumer (reacts to driver.assigned/payment.refunded, in turn
// publishing order.confirmed/order.cancelled) and the outbox publisher
// (drains outbox_events, publishing order.created). A genuinely separate
// process/container from server.ts's HTTP API, so either can be
// deployed, restarted, or scaled independently — a CPU-bound flood of
// RabbitMQ events here never slows down an HTTP response, and an API
// traffic spike never starves the saga consumer of CPU.
//
// Must run before any other import: outbox.repository.ts/
// inbox.repository.ts read process.env.DATABASE_URL (via config/
// index.js) at module-load time, earlier in the import graph than
// dotenv.config() would otherwise run.
import 'dotenv/config';
// Must run before any code that might create a span/metric — this
// process's own TracerProvider/MeterProvider, distinct from server.ts's
// (see config/tracing-worker.ts).
import './src/config/tracing-worker.js';
import './src/config/metrics-worker.js';
import { config } from './src/config/index.js';
import { logger } from './src/config/logger.js';
import { initMessaging } from './src/events/publisher.js';
import { initConsumer } from './src/events/consumer.js';
import { startOutboxPublisher } from './src/outbox/poller.js';
import { markStarted } from './src/services/worker-health.service.js';
import workerApp from './src/worker-app.js';

logger.info('order-worker process starting');

// Each connects independently and reconnects on its own (see
// publisher.ts/consumer.ts/poller.ts) — neither blocks the other, and
// neither blocks this process from reporting itself alive.
initMessaging();
initConsumer();
startOutboxPublisher();

workerApp.listen(config.workerPort, () => {
  logger.info({ port: config.workerPort }, 'order-worker health server listening');
  markStarted();
});
