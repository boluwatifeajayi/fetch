import { Router } from 'express';
import { createOrder, getOrder, listOrders, updateOrderStatus } from '../controllers/order.controller.js';
import { requireAuth } from '../middleware/auth-middleware.js';
import { validateBody, createOrderSchema, updateStatusSchema } from '../middleware/validate.js';

const router = Router();

router.post('', requireAuth, validateBody(createOrderSchema), createOrder);
router.get('', requireAuth, listOrders);
router.get('/:id', requireAuth, getOrder);
router.patch('/:id/status', requireAuth, validateBody(updateStatusSchema), updateOrderStatus);

export default router;
