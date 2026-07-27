// The API half of the API/worker split: HTTP only — request validation,
// authentication, business commands, immediate responses. Every piece
// of async work (the saga consumer, the outbox publisher) now lives in
// worker.ts, a genuinely separate process — this file owns no RabbitMQ
// connection of any kind. Order creation still writes to outbox_events
// in the same Postgres transaction as the order itself (see
// order.repository.ts/order.service.ts); publishing that row is the
// worker's job entirely.
//
// Must run before any other import: order.repository.ts reads
// process.env.DATABASE_URL at module-load time (to build the Prisma
// driver adapter), which is earlier in the import graph than
// config/index.ts's own dotenv.config() call.
import 'dotenv/config';
// Also must run early — before any code that might create a span/
// metric — so the global TracerProvider/MeterProvider exist first.
import { tracerProvider } from './src/config/tracing.js';
import { meterProvider } from './src/config/metrics.js';
import app from './src/app.js';
import { config } from './src/config/index.js';
import { loadPublicKey } from './src/middleware/auth-middleware.js';
import { markStarted, markShuttingDown } from './src/services/health.service.js';
import { prisma } from './src/repositories/order.repository.js';

const PORT = config.port;

// Fetch and cache auth-service's public key before accepting traffic —
// fail fast if auth-service isn't reachable, rather than coming up in a
// half-working state where every authenticated route would 401.
await loadPublicKey();

const httpServer = app.listen(PORT, () => {
  console.log(`[order-api] Server running in ${config.nodeEnv} mode on port ${PORT}`);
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

  console.log(`[order-api] ${signal} received, starting graceful shutdown`);
  markShuttingDown();

  const forceExit = setTimeout(() => {
    console.error('[order-api] graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, FORCE_EXIT_MS);
  forceExit.unref();

  httpServer.close(async (err) => {
    if (err) {
      console.error('[order-api] error closing HTTP server:', err);
    }

    try {
      await prisma.$disconnect();
    } catch (err) {
      console.error('[order-api] error disconnecting Prisma:', err);
    }

    try {
      await tracerProvider.shutdown();
    } catch (err) {
      console.error('[order-api] error flushing tracer provider:', err);
    }

    try {
      await meterProvider.shutdown();
    } catch (err) {
      console.error('[order-api] error flushing meter provider:', err);
    }

    console.log('[order-api] graceful shutdown complete');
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
