import { Router } from 'express';
import { signup, login, getPublicKey } from '../controllers/auth.controller.js';
import { validateBody, signupSchema, loginSchema } from '../middleware/validate.js';

const router = Router();

router.post('/signup', validateBody(signupSchema), signup);
router.post('/login', validateBody(loginSchema), login);

// Public: other services poll/cache this to verify RS256 JWTs themselves,
// without a network call to auth-service on every request.
router.get('/public-key', getPublicKey);

export default router;
