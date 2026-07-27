import express, { Express } from 'express';
import { checkLiveness, checkReadiness, checkStartup } from './services/worker-health.service.js';

// See order-service's identical-in-spirit worker-app.ts for the full
// rationale — no business HTTP surface, just three GET routes reporting
// this process's own internal state.
const app: Express = express();

app.get('/health/live', (req, res) => {
  res.status(200).json(checkLiveness());
});

app.get('/health/startup', (req, res) => {
  const status = checkStartup();
  res.status(status.status === 'UP' ? 200 : 503).json(status);
});

app.get('/health/ready', (req, res) => {
  const status = checkReadiness();
  res.status(status.status === 'UP' ? 200 : 503).json(status);
});

export default app;
