import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { MenuItem } from '../lib/types';

export interface CartLine {
  menuItem: MenuItem;
  quantity: number;
}

interface CartContextValue {
  restaurantId: string | null;
  lines: CartLine[];
  addItem: (restaurantId: string, item: MenuItem) => void;
  removeItem: (menuItemId: string) => void;
  setQuantity: (menuItemId: string, quantity: number) => void;
  clear: () => void;
  totalCents: number;
  itemCount: number;
}

const CartContext = createContext<CartContextValue | null>(null);

// A cart can only ever contain items from one restaurant at a time — the
// same constraint order-service enforces server-side (one restaurantId
// per order) — so adding from a different restaurant replaces the cart
// rather than mixing the two.
export function CartProvider({ children }: { children: ReactNode }) {
  const [restaurantId, setRestaurantId] = useState<string | null>(null);
  const [lines, setLines] = useState<CartLine[]>([]);

  const value = useMemo<CartContextValue>(() => {
    const totalCents = lines.reduce((sum, line) => sum + Number(line.menuItem.price) * 100 * line.quantity, 0);
    const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0);

    return {
      restaurantId,
      lines,
      totalCents,
      itemCount,
      addItem(nextRestaurantId, item) {
        setLines((prev) => {
          const sameRestaurant = restaurantId === nextRestaurantId;
          const base = sameRestaurant ? prev : [];
          const existing = base.find((l) => l.menuItem.id === item.id);
          if (existing) {
            return base.map((l) => (l.menuItem.id === item.id ? { ...l, quantity: l.quantity + 1 } : l));
          }
          return [...base, { menuItem: item, quantity: 1 }];
        });
        setRestaurantId(nextRestaurantId);
      },
      removeItem(menuItemId) {
        setLines((prev) => prev.filter((l) => l.menuItem.id !== menuItemId));
      },
      setQuantity(menuItemId, quantity) {
        setLines((prev) =>
          quantity <= 0
            ? prev.filter((l) => l.menuItem.id !== menuItemId)
            : prev.map((l) => (l.menuItem.id === menuItemId ? { ...l, quantity } : l))
        );
      },
      clear() {
        setLines([]);
        setRestaurantId(null);
      },
    };
  }, [lines, restaurantId]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within a CartProvider');
  return ctx;
}
