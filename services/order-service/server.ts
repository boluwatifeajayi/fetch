// Must run before any other import: order.repository.ts reads
// process.env.DATABASE_URL at module-load time (to build the Prisma
// driver adapter), which is earlier in the import graph than
// config/index.ts's own dotenv.config() call.
import 'dotenv/config';
import app from './src/app.js';
import { config } from './src/config/index.js';
import { loadPublicKey } from './src/middleware/auth-middleware.js';

const PORT = config.port;

// Fetch and cache auth-service's public key before accepting traffic —
// fail fast if auth-service isn't reachable, rather than coming up in a
// half-working state where every authenticated route would 401.
await loadPublicKey();

app.listen(PORT, () => {
  console.log(`[order-service] Server running in ${config.nodeEnv} mode on port ${PORT}`);
});
