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
import { tracerProvider } from './src/config/tracing-worker.js';
import { meterProvider } from './src/config/metrics-worker.js';
import { config } from './src/config/index.js';
import { logger } from './src/config/logger.js';
import { initConsumer, closeConsumer } from './src/events/consumer.js';
import { markStarted, markShuttingDown } from './src/services/worker-health.service.js';
import workerApp from './src/worker-app.js';

logger.info('notification-worker process starting');

initConsumer();

const httpServer = workerApp.listen(config.workerPort, () => {
  logger.info({ port: config.workerPort }, 'notification-worker health server listening');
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

  logger.info({ signal }, 'notification-worker: starting graceful shutdown');
  markShuttingDown();

  const forceExit = setTimeout(() => {
    logger.error('notification-worker: graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, FORCE_EXIT_MS);
  forceExit.unref();

  try {
    await closeConsumer();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'notification-worker: error closing RabbitMQ consumer');
  }

  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
    // Idle keep-alive health-check connections would otherwise hold this
    // pending until Node's default keepAliveTimeout (~5s) elapses.
    httpServer.closeIdleConnections();
  });

  try {
    await tracerProvider.shutdown();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'notification-worker: error flushing tracer provider');
  }

  try {
    await meterProvider.shutdown();
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'notification-worker: error flushing meter provider');
  }

  logger.info('notification-worker: graceful shutdown complete');
  clearTimeout(forceExit);
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
