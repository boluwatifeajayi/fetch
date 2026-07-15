import app from './src/app.js';
import { config } from './src/config/index.js';

const PORT = config.port;

app.listen(PORT, () => {
  console.log(`[notification-service] Server running in ${config.nodeEnv} mode on port ${PORT}`);
});
