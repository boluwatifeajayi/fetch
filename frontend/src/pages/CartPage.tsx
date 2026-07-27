import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import * as api from '../lib/api';
import { apiErrorMessage } from '../lib/api';
import { EmptyState, ErrorBanner } from '../components/Feedback';

export function CartPage() {
  const { lines, restaurantId, setQuantity, removeItem, clear, totalCents } = useCart();
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();

  const [error, setError] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);

  async function placeOrder() {
    if (!restaurantId) return;
    setError(null);
    setPlacing(true);
    try {
      const order = await api.createOrder({
        restaurantId,
        items: lines.map((l) => ({ menuItemId: l.menuItem.id, name: l.menuItem.name, quantity: l.quantity })),
      });
      clear();
      navigate(`/orders/${order.id}`);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setPlacing(false);
    }
  }

  if (lines.length === 0) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-10">
        <h1 className="text-2xl font-semibold text-white">Your cart</h1>
        <div className="mt-8">
          <EmptyState title="Your cart is empty" hint="Add something from a restaurant's menu first." />
        </div>
        <Link to="/" className="mt-6 inline-block text-sm text-orange-400 hover:underline">
          Browse restaurants
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-white">Your cart</h1>

      <div className="mt-8 divide-y divide-white/5 rounded-xl border border-white/10 bg-white/5">
        {lines.map((line) => (
          <div key={line.menuItem.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div>
              <p className="font-medium text-white">{line.menuItem.name}</p>
              <p className="text-sm text-neutral-400">${Number(line.menuItem.price).toFixed(2)} each</p>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 rounded-md border border-white/10">
                <button
                  onClick={() => setQuantity(line.menuItem.id, line.quantity - 1)}
                  className="px-2 py-1 text-neutral-300 hover:text-white"
                >
                  −
                </button>
                <span className="w-4 text-center text-sm text-white">{line.quantity}</span>
                <button
                  onClick={() => setQuantity(line.menuItem.id, line.quantity + 1)}
                  className="px-2 py-1 text-neutral-300 hover:text-white"
                >
                  +
                </button>
              </div>
              <button
                onClick={() => removeItem(line.menuItem.id)}
                className="text-xs text-neutral-500 hover:text-rose-400"
              >
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-6 flex items-center justify-between text-white">
        <span className="text-neutral-400">Subtotal (recomputed server-side by order-service)</span>
        <span className="text-lg font-semibold">${(totalCents / 100).toFixed(2)}</span>
      </div>

      {error && (
        <div className="mt-4">
          <ErrorBanner message={error} />
        </div>
      )}

      {isAuthenticated ? (
        <button
          onClick={placeOrder}
          disabled={placing}
          className="mt-6 w-full rounded-md bg-orange-500 px-4 py-3 font-medium text-white transition hover:bg-orange-400 disabled:opacity-50"
        >
          {placing ? 'Placing order…' : 'Place order'}
        </button>
      ) : (
        <Link
          to="/login"
          state={{ from: '/cart' }}
          className="mt-6 block w-full rounded-md bg-orange-500 px-4 py-3 text-center font-medium text-white transition hover:bg-orange-400"
        >
          Log in to place order
        </Link>
      )}
    </div>
  );
}
