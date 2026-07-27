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
import './src/config/tracing.js';
import './src/config/metrics.js';
import app from './src/app.js';
import { config } from './src/config/index.js';
import { loadPublicKey } from './src/middleware/auth-middleware.js';
import { markStarted } from './src/services/health.service.js';

const PORT = config.port;

// Fetch and cache auth-service's public key before accepting traffic —
// fail fast if auth-service isn't reachable, rather than coming up in a
// half-working state where every authenticated route would 401.
await loadPublicKey();

app.listen(PORT, () => {
  console.log(`[order-api] Server running in ${config.nodeEnv} mode on port ${PORT}`);
  markStarted();
});
