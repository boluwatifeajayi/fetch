import { Request, Response, NextFunction } from 'express';
import { dispatchNotification } from '../services/notification.service.js';

export const createNotification = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = dispatchNotification(req.body, req.log);
    res.status(202).json(result);
  } catch (error) {
    next(error);
  }
};
