import { Request, Response, NextFunction } from 'express';
import { z, ZodType } from 'zod';
// Default import + destructure for the runtime value (z.enum needs the
// actual object below) — see order.repository.ts for why plain named
// imports break under real ESM with this Prisma version.
import pkg from '@prisma/client';
const { OrderStatus } = pkg;
import { ValidationError } from '../errors/app-error.js';

export const createOrderSchema = z.object({
  restaurantId: z.string().min(1),
  items: z
    .array(
      z.object({
        menuItemId: z.string().min(1),
        name: z.string().min(1),
        quantity: z.number().int().positive(),
      })
    )
    .min(1, 'An order must have at least one item'),
});

export const updateStatusSchema = z.object({
  status: z.enum(OrderStatus),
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
