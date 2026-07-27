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
import { tracerProvider } from './src/config/tracing-worker.js';
import { meterProvider } from './src/config/metrics-worker.js';
import { config } from './src/config/index.js';
import { logger } from './src/config/logger.js';
import { initMessaging, closeMessaging } from './src/events/publisher.js';
import { initConsumer, closeConsumer } from './src/events/consumer.js';
import { startOutboxPublisher, stopOutboxPublisher } from './src/outbox/poller.js';
import { markStarted, markShuttingDown } from './src/services/worker-health.service.js';
import { prisma as outboxPrisma } from './src/repositories/outbox.repository.js';
import { prisma as inboxPrisma } from './src/repositories/inbox.repository.js';
import workerApp from './src/worker-app.js';

logger.info('order-worker process starting');

// Each connects independently and reconnects on its own (see
// publisher.ts/consumer.ts/poller.ts) — neither blocks the other, and
// neither blocks this process from reporting itself alive.
initMessaging();
initConsumer();
startOutboxPublisher();

const httpServer = workerApp.listen(config.workerPort, () => {
  logger.info({ port: config.workerPort }, 'order-worker health server listening');
  markStarted();
});

// Docker's default `docker stop` grace window before SIGKILL is 10s —
// this force-exit timer stays comfortably under that so a stuck
// shutdown still exits cleanly instead of being killed mid-cleanup.
const FORCE_EXIT_MS = 8000;

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info({ signal }, 'order-worker: starting graceful shutdown');
  markShuttingDown();

  const forceExit = setTimeout(() => {
    logger.error('order-worker: graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, FORCE_EXIT_MS);
  forceExit.unref();

  // Stop taking new work first — new saga messages, new outbox poll
  // cycles — then let whatever's already in flight finish (ack/nack,
  // publish, DB write) before tearing down connections/pools.
  try {
    await closeConsumer();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'order-worker: error closing saga consumer');
  }

  try {
    await stopOutboxPublisher();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'order-worker: error stopping outbox publisher');
  }

  try {
    await closeMessaging();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'order-worker: error closing publisher connection');
  }

  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
    // Idle keep-alive health-check connections would otherwise hold this
    // pending until Node's default keepAliveTimeout (~5s) elapses.
    httpServer.closeIdleConnections();
  });

  try {
    await outboxPrisma.$disconnect();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'order-worker: error disconnecting outbox Prisma client');
  }

  try {
    await inboxPrisma.$disconnect();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'order-worker: error disconnecting inbox Prisma client');
  }

  try {
    await tracerProvider.shutdown();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'order-worker: error flushing tracer provider');
  }

  try {
    await meterProvider.shutdown();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'order-worker: error flushing meter provider');
  }

  logger.info('order-worker: graceful shutdown complete');
  clearTimeout(forceExit);
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
