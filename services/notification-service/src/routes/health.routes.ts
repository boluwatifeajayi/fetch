import { Router } from 'express';
import { getLiveness, getReadiness, getStartup } from '../controllers/health.controller.js';

const router = Router();

router.get('/live', getLiveness);
router.get('/ready', getReadiness);
router.get('/startup', getStartup);

export default router;
