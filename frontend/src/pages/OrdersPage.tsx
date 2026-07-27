import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import * as api from '../lib/api';
import { apiErrorMessage } from '../lib/api';
import { EmptyState, ErrorBanner, Spinner } from '../components/Feedback';
import { StatusBadge } from '../components/StatusBadge';

// Orders in flight (not yet terminal) are worth polling — their status
// moves asynchronously via the saga (payment -> driver-matching ->
// order-service consuming the result), not from anything this tab does.
const TERMINAL = new Set(['DELIVERED', 'CANCELLED']);

export function OrdersPage() {
  const { data, isPending, error } = useQuery({
    queryKey: ['orders'],
    queryFn: api.listOrders,
    refetchInterval: (query) => {
      const orders = query.state.data;
      const hasActiveOrder = orders?.some((o) => !TERMINAL.has(o.status));
      return hasActiveOrder ? 3000 : false;
    },
  });

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-white">My orders</h1>

      <div className="mt-8">
        {isPending && <Spinner />}
        {error && <ErrorBanner message={apiErrorMessage(error)} />}
        {data && data.length === 0 && (
          <EmptyState title="No orders yet" hint="Place one from a restaurant's menu." />
        )}

        {data && data.length > 0 && (
          <div className="divide-y divide-white/5 rounded-xl border border-white/10 bg-white/5">
            {[...data]
              .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
              .map((order) => (
                <Link
                  key={order.id}
                  to={`/orders/${order.id}`}
                  className="flex items-center justify-between gap-4 px-4 py-4 transition hover:bg-white/[0.04]"
                >
                  <div>
                    <p className="font-mono text-xs text-neutral-500">{order.id}</p>
                    <p className="mt-1 text-sm text-neutral-300">
                      {order.items.length} item{order.items.length === 1 ? '' : 's'} · $
                      {Number(order.totalAmount).toFixed(2)}
                    </p>
                  </div>
                  <StatusBadge status={order.status} />
                </Link>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}
