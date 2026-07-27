import { CorsOptions } from 'cors';
import { logger } from './logger.js';
import { config } from './index.js';
import { ForbiddenError } from '../errors/app-error.js';

// See gateway's identical-in-spirit cors-options.ts for the full
// rationale — replaces a zero-argument `cors()` (reflects any Origin,
// i.e. no access control at all) with an explicit allowlist.
export const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    if (!origin || config.corsAllowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    logger.warn({ origin }, 'CORS: rejected request from disallowed origin');
    // A recognized AppError, not a bare Error — see gateway's
    // cors-options.ts for why (errorHandler's `instanceof AppError`
    // branch vs. its generic 500 path).
    callback(new ForbiddenError('Not allowed by CORS'));
  },
  credentials: true,
};
