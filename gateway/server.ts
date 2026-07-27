// Must be the first imports: the global TracerProvider/MeterProvider
// need to exist before app.js (and everything it imports) has any
// chance of creating a span or recording a metric.
import { tracerProvider } from './src/config/tracing.js';
import { meterProvider } from './src/config/metrics.js';
import app from './src/app.js';
import { config } from './src/config/index.js';
import { markStarted, markShuttingDown } from './src/services/health.service.js';
import { redisClient } from './src/config/redis.js';

const PORT = config.port;

const httpServer = app.listen(PORT, () => {
  console.log(`[gateway] Server running in ${config.nodeEnv} mode on port ${PORT}`);
  markStarted();
});

// Docker's default `docker stop` grace window before SIGKILL is 10s — this
// force-exit timer stays comfortably under that so a stuck shutdown still
// exits cleanly instead of being killed mid-cleanup.
const FORCE_EXIT_MS = 8000;

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`[gateway] ${signal} received, starting graceful shutdown`);
  markShuttingDown();

  const forceExit = setTimeout(() => {
    console.error('[gateway] graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, FORCE_EXIT_MS);
  forceExit.unref();

  httpServer.close(async (err) => {
    if (err) {
      console.error('[gateway] error closing HTTP server:', err);
    }

    try {
      await redisClient.quit();
    } catch (err) {
      console.error('[gateway] error closing Redis connection:', err);
    }

    try {
      await tracerProvider.shutdown();
    } catch (err) {
      console.error('[gateway] error flushing tracer provider:', err);
    }

    try {
      await meterProvider.shutdown();
    } catch (err) {
      console.error('[gateway] error flushing meter provider:', err);
    }

    console.log('[gateway] graceful shutdown complete');
    clearTimeout(forceExit);
    process.exit(0);
  });
  // Without this, an idle keep-alive connection sitting between requests
  // would hold close()'s callback pending until Node's default
  // keepAliveTimeout (~5s) elapses on its own — this closes idle sockets
  // immediately while a connection mid-request is left alone to finish
  // naturally.
  httpServer.closeIdleConnections();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
