import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import * as api from '../lib/api';
import { apiErrorMessage } from '../lib/api';
import { EmptyState, ErrorBanner, Spinner } from '../components/Feedback';
import { useCart } from '../context/CartContext';
import type { MenuItem } from '../lib/types';

function groupByCategory(items: MenuItem[]): Map<string, MenuItem[]> {
  const groups = new Map<string, MenuItem[]>();
  for (const item of items) {
    const list = groups.get(item.category) ?? [];
    list.push(item);
    groups.set(item.category, list);
  }
  return groups;
}

export function RestaurantDetailPage() {
  const { restaurantId } = useParams<{ restaurantId: string }>();
  const navigate = useNavigate();
  const { addItem, restaurantId: cartRestaurantId, lines } = useCart();

  const restaurantQuery = useQuery({
    queryKey: ['restaurant', restaurantId],
    queryFn: () => api.getRestaurant(restaurantId!),
    enabled: !!restaurantId,
  });

  const menuQuery = useQuery({
    queryKey: ['menu-items', restaurantId],
    queryFn: () => api.listMenuItems(restaurantId!),
    enabled: !!restaurantId,
  });

  if (restaurantQuery.isPending || menuQuery.isPending) return <Spinner />;
  if (restaurantQuery.error) return <ErrorBanner message={apiErrorMessage(restaurantQuery.error)} />;
  if (menuQuery.error) return <ErrorBanner message={apiErrorMessage(menuQuery.error)} />;

  const restaurant = restaurantQuery.data!;
  const menuItems = menuQuery.data ?? [];
  const groups = groupByCategory(menuItems);
  const switchingRestaurant = cartRestaurantId !== null && cartRestaurantId !== restaurantId && lines.length > 0;

  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      <Link to="/" className="text-sm text-neutral-500 hover:text-neutral-300">
        ← Restaurants
      </Link>

      <h1 className="mt-3 text-2xl font-semibold text-white">{restaurant.name}</h1>
      <p className="mt-1 text-sm text-neutral-400">
        {restaurant.cuisine_type} · {restaurant.address}
      </p>

      {switchingRestaurant && (
        <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          Adding an item here will clear your cart from the other restaurant — order-service only allows one
          restaurant per order.
        </p>
      )}

      <div className="mt-8 space-y-8">
        {menuItems.length === 0 && <EmptyState title="No menu items yet" />}

        {Array.from(groups.entries()).map(([category, items]) => (
          <section key={category}>
            <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-neutral-500">{category}</h2>
            <div className="divide-y divide-white/5 rounded-xl border border-white/10 bg-white/5">
              {items.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-4 px-4 py-3">
                  <div>
                    <p className="font-medium text-white">{item.name}</p>
                    {item.description && <p className="mt-0.5 text-sm text-neutral-400">{item.description}</p>}
                    {!item.is_available && <p className="mt-0.5 text-xs text-rose-400">Currently unavailable</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="text-sm text-neutral-300">${Number(item.price).toFixed(2)}</span>
                    <button
                      disabled={!item.is_available}
                      onClick={() => addItem(restaurantId!, item)}
                      className="rounded-md bg-orange-500 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:bg-neutral-700 disabled:text-neutral-400"
                    >
                      Add
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      {lines.length > 0 && (
        <button
          onClick={() => navigate('/cart')}
          className="fixed bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-orange-500 px-6 py-3 text-sm font-medium text-white shadow-lg shadow-orange-500/20 transition hover:bg-orange-400"
        >
          View cart · {lines.reduce((n, l) => n + l.quantity, 0)} item{lines.length === 1 ? '' : 's'}
        </button>
      )}
    </div>
  );
}
