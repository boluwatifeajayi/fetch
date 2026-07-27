import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';

export function Navbar() {
  const { user, isAuthenticated, logout } = useAuth();
  const { itemCount } = useCart();
  const navigate = useNavigate();

  return (
    <header className="sticky top-0 z-10 border-b border-white/10 bg-neutral-950/80 backdrop-blur">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
        <Link to="/" className="flex items-center gap-2 text-lg font-semibold text-white">
          <span className="text-xl">🐕</span>
          Fetch
        </Link>

        <nav className="flex items-center gap-6 text-sm text-neutral-300">
          <Link to="/" className="transition hover:text-white">
            Restaurants
          </Link>
          {isAuthenticated && (
            <Link to="/orders" className="transition hover:text-white">
              My orders
            </Link>
          )}
          <Link to="/cart" className="relative transition hover:text-white">
            Cart
            {itemCount > 0 && (
              <span className="absolute -right-3 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange-500 px-1 text-[10px] font-semibold text-white">
                {itemCount}
              </span>
            )}
          </Link>

          {isAuthenticated ? (
            <div className="flex items-center gap-3">
              <span className="text-neutral-500">{user?.firstName}</span>
              <button
                onClick={() => {
                  logout();
                  navigate('/');
                }}
                className="rounded-md border border-white/10 px-3 py-1.5 text-neutral-300 transition hover:border-white/20 hover:text-white"
              >
                Log out
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <Link to="/login" className="transition hover:text-white">
                Log in
              </Link>
              <Link
                to="/signup"
                className="rounded-md bg-orange-500 px-3 py-1.5 font-medium text-white transition hover:bg-orange-400"
              >
                Sign up
              </Link>
            </div>
          )}
        </nav>
      </div>
    </header>
  );
}
