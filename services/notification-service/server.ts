// Must run before any other import: the global TracerProvider/
// MeterProvider need to exist before app.js (and everything it imports)
// has any chance of creating a span or recording a metric.
import './src/config/tracing.js';
import './src/config/metrics.js';
import app from './src/app.js';
import { config } from './src/config/index.js';
import { initConsumer } from './src/events/consumer.js';
import { markStarted } from './src/services/health.service.js';

const PORT = config.port;

// Not awaited: the HTTP endpoint (POST /notifications) works independently
// of RabbitMQ. This connects in the background and reconnects on its own.
initConsumer();

app.listen(PORT, () => {
  console.log(`[notification-service] Server running in ${config.nodeEnv} mode on port ${PORT}`);
  markStarted();
});
