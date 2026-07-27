import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md px-6 py-24 text-center">
      <p className="text-6xl">🐕</p>
      <h1 className="mt-4 text-xl font-semibold text-white">Nothing to fetch here</h1>
      <Link to="/" className="mt-4 inline-block text-sm text-orange-400 hover:underline">
        Back to restaurants
      </Link>
    </div>
  );
}
