import { Request, Response, NextFunction } from 'express';
import * as authService from '../services/auth.service.js';
import { config } from '../config/index.js';

export const signup = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, password, firstName, lastName } = req.body;
    req.log.info({ email }, 'signing up user');
    const result = await authService.signup(email, password, firstName, lastName);
    req.log.info({ userId: result.user.id }, 'user signed up');
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

export const login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, password } = req.body;
    req.log.info({ email }, 'logging in user');
    const result = await authService.login(email, password);
    req.log.info({ userId: result.user.id }, 'user logged in');
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

// Other services fetch this once (e.g. on boot) and cache it locally so
// they can verify RS256 tokens without calling back into auth-service
// on every request. The private key never leaves this service.
export const getPublicKey = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    res.status(200).type('text/plain').send(config.jwt.publicKey);
  } catch (error) {
    next(error);
  }
};
