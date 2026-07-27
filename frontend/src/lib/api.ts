import axios, { AxiosError } from 'axios';
import type {
  ApiErrorBody,
  Assignment,
  AuthResponse,
  CreateOrderItemInput,
  MenuItem,
  Order,
  OrderStatus,
  Restaurant,
  Transaction,
} from './types';

// The frontend only ever talks to the gateway, never a service directly —
// the gateway is a pure reverse proxy (see gateway/src/routes/*) so every
// path below is forwarded byte-for-byte to the matching downstream service.
const GATEWAY_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3000';

export const TOKEN_STORAGE_KEY = 'fetch.token';

export const client = axios.create({ baseURL: GATEWAY_URL });

client.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Every service in this system responds to errors with the same
// { error, message } shape (see each controller's exception handler) —
// this normalizes an axios failure into that message for display.
export function apiErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const body = (err as AxiosError<ApiErrorBody>).response?.data;
    if (body?.message) return body.message;
    if (err.code === 'ERR_NETWORK') return 'Could not reach the gateway — is it running?';
  }
  return err instanceof Error ? err.message : 'Something went wrong';
}

// --- auth-service (proxied at /auth) ---

export async function signup(input: {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
}): Promise<AuthResponse> {
  const { data } = await client.post<AuthResponse>('/auth/signup', input);
  return data;
}

export async function login(input: { email: string; password: string }): Promise<AuthResponse> {
  const { data } = await client.post<AuthResponse>('/auth/login', input);
  return data;
}

// --- restaurant-service (proxied at /restaurants, /menu-items) ---

export async function listRestaurants(): Promise<Restaurant[]> {
  const { data } = await client.get<Restaurant[]>('/restaurants');
  return data;
}

export async function getRestaurant(restaurantId: string): Promise<Restaurant> {
  const { data } = await client.get<Restaurant>(`/restaurants/${restaurantId}`);
  return data;
}

export async function listMenuItems(restaurantId: string): Promise<MenuItem[]> {
  const { data } = await client.get<MenuItem[]>(`/restaurants/${restaurantId}/menu-items`);
  return data;
}

// --- order-service (proxied at /orders) ---

export async function createOrder(input: {
  restaurantId: string;
  items: CreateOrderItemInput[];
}): Promise<Order> {
  const { data } = await client.post<Order>('/orders', input);
  return data;
}

export async function listOrders(): Promise<Order[]> {
  const { data } = await client.get<Order[]>('/orders');
  return data;
}

export async function getOrder(orderId: string): Promise<Order> {
  const { data } = await client.get<Order>(`/orders/${orderId}`);
  return data;
}

export async function updateOrderStatus(orderId: string, status: OrderStatus): Promise<Order> {
  const { data } = await client.patch<Order>(`/orders/${orderId}/status`, { status });
  return data;
}

// --- driver-matching-service (proxied at /assignments) ---
// No auth on this route (see driver-matching-service's routers) — a
// 404 here just means no driver has been assigned yet, not an error.

export async function getAssignment(orderId: string): Promise<Assignment | null> {
  try {
    const { data } = await client.get<Assignment>(`/assignments/${orderId}`);
    return data;
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) return null;
    throw err;
  }
}

// --- payment-service (proxied at /payments) ---
// Same "404 means not there yet" story as assignments above — a fresh
// order's payment hasn't been staged by the saga consumer yet.

export async function getTransaction(orderId: string): Promise<Transaction | null> {
  try {
    const { data } = await client.get<Transaction>(`/payments/${orderId}`);
    return data;
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) return null;
    throw err;
  }
}
