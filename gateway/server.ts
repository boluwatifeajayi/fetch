// Must be the first imports: the global TracerProvider/MeterProvider
// need to exist before app.js (and everything it imports) has any
// chance of creating a span or recording a metric.
import './src/config/tracing.js';
import './src/config/metrics.js';
import app from './src/app.js';
import { config } from './src/config/index.js';
import { markStarted } from './src/services/health.service.js';

const PORT = config.port;

app.listen(PORT, () => {
  console.log(`[gateway] Server running in ${config.nodeEnv} mode on port ${PORT}`);
  markStarted();
});
