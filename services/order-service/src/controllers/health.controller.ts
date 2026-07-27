import { Request, Response, NextFunction } from 'express';
import { checkLiveness, checkReadiness, checkStartup } from '../services/health.service.js';

export const getLiveness = (req: Request, res: Response): void => {
  res.status(200).json(checkLiveness());
};

export const getStartup = (req: Request, res: Response): void => {
  const status = checkStartup();
  res.status(status.status === 'UP' ? 200 : 503).json(status);
};

export const getReadiness = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const status = await checkReadiness();
    res.status(status.status === 'UP' ? 200 : 503).json(status);
  } catch (error) {
    next(error);
  }
};
