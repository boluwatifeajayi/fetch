import { Router } from 'express';
import { createNotification } from '../controllers/notification.controller.js';
import { validateBody, notificationSchema } from '../middleware/validate.js';

const router = Router();

router.post('', validateBody(notificationSchema), createNotification);

export default router;
