// Must run before any other import: user.repository.ts reads
// process.env.DATABASE_URL at module-load time (to build the Prisma
// driver adapter), which is earlier in the import graph than
// config/index.ts's own dotenv.config() call.
import 'dotenv/config';
import app from './src/app.js';
import { config } from './src/config/index.js';
import { markStarted } from './src/services/health.service.js';

const PORT = config.port;

app.listen(PORT, () => {
  console.log(`[auth-service] Server running in ${config.nodeEnv} mode on port ${PORT}`);
  markStarted();
});
