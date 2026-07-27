// A dedicated process, not a background task inside server.ts — it can
// be started, stopped, and scaled independently of the HTTP API, and
// the API server no longer has (or needs) any direct RabbitMQ publish
// responsibility for order.created. See src/outbox/poller.ts.
//
// Must run before any other import: outbox.repository.ts reads
// process.env.DATABASE_URL at module-load time (to build the Prisma
// driver adapter), earlier in the import graph than dotenv.config()
// would otherwise run.
import 'dotenv/config';
// Must run before any code that might create a span/metric — a separate
// TracerProvider/MeterProvider from server.ts's, since this is a
// separate process.
import './src/config/tracing-outbox.js';
import './src/config/metrics-outbox.js';
import { startOutboxPublisher } from './src/outbox/poller.js';
import { logger } from './src/config/logger.js';

logger.info('outbox publisher process starting');
startOutboxPublisher();
