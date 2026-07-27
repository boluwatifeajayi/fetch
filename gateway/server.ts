// Must be the first import: the global TracerProvider needs to exist
// before app.js (and everything it imports) has any chance of creating
// a span.
import './src/config/tracing.js';
import app from './src/app.js';
import { config } from './src/config/index.js';

const PORT = config.port;

app.listen(PORT, () => {
  console.log(`[gateway] Server running in ${config.nodeEnv} mode on port ${PORT}`);
});
