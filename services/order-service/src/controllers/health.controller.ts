import { Request, Response, NextFunction } from 'express';
import { checkHealth } from '../services/health.service.js';

export const getHealth = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const healthStatus = await checkHealth();
    res.status(200).json(healthStatus);
  } catch (error) {
    next(error);
  }
};
