import express, { Express } from 'express';
import { checkLiveness, checkReadiness, checkStartup } from './services/worker-health.service.js';

// A worker has no business-facing HTTP surface at all — this exists
// purely so an orchestrator (or a curious operator) has something to
// poll. No helmet/CORS/rate-limiting: nothing here is reachable from a
// browser or carries request bodies worth validating, just three GET
// routes reporting this process's own internal state.
const app: Express = express();

app.get('/health/live', (req, res) => {
  res.status(200).json(checkLiveness());
});

app.get('/health/startup', (req, res) => {
  const status = checkStartup();
  res.status(status.status === 'UP' ? 200 : 503).json(status);
});

app.get('/health/ready', async (req, res) => {
  const status = await checkReadiness();
  res.status(status.status === 'UP' ? 200 : 503).json(status);
});

export default app;
