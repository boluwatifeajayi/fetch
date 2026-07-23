import { Request, Response, NextFunction } from 'express';
import * as orderService from '../services/order.service.js';

export const createOrder = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { restaurantId, items } = req.body;
    const order = await orderService.createOrder(
      req.user!.userId,
      restaurantId,
      items,
      req.requestId,
      req.log
    );
    res.status(201).json(order);
  } catch (error) {
    next(error);
  }
};

export const getOrder = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const order = await orderService.getOrderById(req.params.id, req.user!.userId);
    res.status(200).json(order);
  } catch (error) {
    next(error);
  }
};

export const listOrders = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const orders = await orderService.listOrdersForUser(req.user!.userId);
    res.status(200).json(orders);
  } catch (error) {
    next(error);
  }
};

export const updateOrderStatus = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const order = await orderService.updateOrderStatus(req.params.id, req.body.status);
    res.status(200).json(order);
  } catch (error) {
    next(error);
  }
};
