import { Request, Response, NextFunction } from 'express';
import { z, ZodType } from 'zod';
import { ValidationError } from '../errors/app-error.js';

export const notificationSchema = z.object({
  userId: z.string().min(1),
  type: z.string().min(1),
  channel: z.enum(['push', 'email', 'sms']),
  payload: z.record(z.string(), z.unknown()),
});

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
