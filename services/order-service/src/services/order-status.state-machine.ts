import type { OrderStatus } from '@prisma/client';
import { InvalidStatusTransitionError } from '../errors/app-error.js';

// PENDING -> CONFIRMED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED is the
// happy path. CANCELLED is a side-branch, but only reachable early — once
// food is being prepared, cancelling isn't realistic, so PREPARING and
// later states have no exit except forward.
const VALID_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export function assertValidTransition(from: OrderStatus, to: OrderStatus): void {
  if (!VALID_TRANSITIONS[from].includes(to)) {
    throw new InvalidStatusTransitionError(`Cannot transition order from ${from} to ${to}`);
  }
}
