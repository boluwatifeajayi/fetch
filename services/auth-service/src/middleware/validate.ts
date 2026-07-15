import { Request, Response, NextFunction } from 'express';
import { z, ZodType } from 'zod';
import { ValidationError } from '../errors/app-error.js';

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  // Length only, not composition rules — bcrypt already makes short
  // guessable passwords the weak point, and composition rules push
  // users toward predictable patterns (Password1!) more than they help.
  // max(72) matches bcrypt's own limit: it silently ignores bytes past 72,
  // so anything longer would be truncated rather than rejected.
  password: z.string().min(8).max(72),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

// Validates and replaces req.body with the parsed (trimmed/normalized) data,
// so downstream code never has to re-trim or re-lowercase anything.
export function validateBody(schema: ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      next(new ValidationError(result.error.issues.map((i) => i.message).join(', ')));
      return;
    }
    req.body = result.data;
    next();
  };
}
