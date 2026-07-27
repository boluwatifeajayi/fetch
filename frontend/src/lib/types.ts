export type UserRole = 'CUSTOMER' | 'DRIVER' | 'RESTAURANT' | 'ADMIN';

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  isEmailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthResponse {
  user: User;
  token: string;
}

export interface Restaurant {
  id: string;
  name: string;
  address: string;
  cuisine_type: string;
  is_active: boolean;
  owner_id: string;
  created_at: string;
}

export interface MenuItem {
  id: string;
  restaurant_id: string;
  name: string;
  description: string | null;
  price: string;
  is_available: boolean;
  category: string;
  created_at: string;
}

export type OrderStatus = 'PENDING' | 'CONFIRMED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export interface OrderItem {
  id: string;
  orderId: string;
  menuItemId: string;
  nameSnapshot: string;
  priceSnapshot: string;
  quantity: number;
}

export interface Order {
  id: string;
  userId: string;
  restaurantId: string;
  status: OrderStatus;
  totalAmount: string;
  createdAt: string;
  updatedAt: string;
  items: OrderItem[];
}

export interface CreateOrderItemInput {
  menuItemId: string;
  name: string;
  quantity: number;
}

export interface Assignment {
  id: string;
  order_id: string;
  driver_id: string;
  status: string;
  assigned_at: string;
}

export interface Transaction {
  id: string;
  order_id: string;
  amount: string;
  currency: string;
  status: string;
  stripe_payment_intent_id: string;
  created_at: string;
}

export interface ApiErrorBody {
  error: string;
  message: string;
}
