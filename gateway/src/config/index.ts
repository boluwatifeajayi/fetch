import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  // DB 1, not restaurant-service's DB 0 — separate keyspace for rate-
  // limit keys, so e.g. a `FLUSHDB` against one during testing can never
  // touch the other's cache entries.
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379/1',
  services: {
    auth: process.env.AUTH_SERVICE_URL || 'http://localhost:3001',
    restaurant: process.env.RESTAURANT_SERVICE_URL || 'http://localhost:3002',
    order: process.env.ORDER_SERVICE_URL || 'http://localhost:3003',
    driver: process.env.DRIVER_SERVICE_URL || 'http://localhost:3004',
    payment: process.env.PAYMENT_SERVICE_URL || 'http://localhost:3005',
    notification: process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3006',
  },
};
