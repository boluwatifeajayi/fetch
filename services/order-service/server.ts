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
import { initMessaging } from './src/events/publisher.js';
import { initConsumer } from './src/events/consumer.js';
import { markStarted } from './src/services/health.service.js';

const PORT = config.port;

// Fetch and cache auth-service's public key before accepting traffic —
// fail fast if auth-service isn't reachable, rather than coming up in a
// half-working state where every authenticated route would 401.
await loadPublicKey();

// Deliberately not awaited: RabbitMQ is a side effect, not a dependency
// of this service's core job of creating orders (order.created itself
// goes out via the outbox pattern now — see outbox-publisher.ts — this
// connection is only for order.confirmed/order.cancelled, published in
// reaction to saga events). Connects in the background and reconnects
// on its own.
initMessaging();
// Also not awaited, same reasoning — order-service reacts to the rest of
// the saga (driver.assigned, payment.refunded) as a background consumer.
initConsumer();

app.listen(PORT, () => {
  console.log(`[order-service] Server running in ${config.nodeEnv} mode on port ${PORT}`);
  markStarted();
});
