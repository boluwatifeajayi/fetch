import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import * as api from '../lib/api';
import { apiErrorMessage } from '../lib/api';
import { EmptyState, ErrorBanner, Spinner } from '../components/Feedback';

export function RestaurantsPage() {
  const { data, isPending, error } = useQuery({
    queryKey: ['restaurants'],
    queryFn: api.listRestaurants,
  });

  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-white">Restaurants</h1>
      <p className="mt-1 text-sm text-neutral-400">Served straight from restaurant-service via the gateway.</p>

      <div className="mt-8">
        {isPending && <Spinner />}
        {error && <ErrorBanner message={apiErrorMessage(error)} />}
        {data && data.length === 0 && (
          <EmptyState title="No restaurants yet" hint="Seed one via restaurant-service's POST /restaurants." />
        )}

        {data && data.length > 0 && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {data.map((r) => (
              <Link
                key={r.id}
                to={`/restaurants/${r.id}`}
                className="group rounded-xl border border-white/10 bg-white/5 p-5 transition hover:border-orange-500/40 hover:bg-white/[0.07]"
              >
                <div className="flex items-start justify-between gap-2">
                  <h2 className="font-medium text-white group-hover:text-orange-400">{r.name}</h2>
                  {!r.is_active && (
                    <span className="shrink-0 rounded-full border border-white/10 px-2 py-0.5 text-[10px] text-neutral-400">
                      inactive
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm text-neutral-400">{r.cuisine_type}</p>
                <p className="mt-3 text-xs text-neutral-500">{r.address}</p>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
