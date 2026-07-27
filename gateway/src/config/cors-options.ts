import { CorsOptions } from 'cors';
import { logger } from './logger.js';
import { config } from './index.js';
import { ForbiddenError } from '../errors/app-error.js';

// Replaces the previous `app.use(cors())` — zero-argument cors()
// reflects whatever Origin header the request sent, i.e. every origin is
// allowed. An explicit allowlist (config.corsAllowedOrigins, itself
// validated at startup — see config/index.ts) is what makes this a
// real access control instead of a formality.
export const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    // No Origin header at all means this isn't a browser cross-origin
    // request in the first place (curl, server-to-server calls, this
    // gateway's own health checks) — nothing for CORS to police, and
    // blocking it would break every non-browser caller for no security
    // benefit (Origin can't be meaningfully spoofed by a browser, and a
    // non-browser client ignores CORS response headers entirely anyway).
    if (!origin || config.corsAllowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    logger.warn({ origin }, 'CORS: rejected request from disallowed origin');
    // A recognized AppError, not a bare Error — errorHandler's
    // `instanceof AppError` branch responds with this exact status/
    // message instead of falling through to its generic 500 path
    // (which logs the error server-side and would otherwise report a
    // deliberate access-control decision as an "unhandled error").
    callback(new ForbiddenError('Not allowed by CORS'));
  },
  credentials: true,
};
