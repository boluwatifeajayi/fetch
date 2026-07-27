# Fetch — Frontend

A React/TypeScript/Vite single-page app for the Fetch food-delivery platform. Browse restaurants, place an order, and watch it move through the real saga (payment → driver assignment → delivery) documented in the [repo root README](../README.md#frontend).

Talks only to the gateway (`VITE_API_BASE_URL`, defaults to `http://localhost:3000`) — never a service directly.

## Running

```bash
pnpm install
cp .env.example .env
pnpm run dev
```

Requires the rest of the stack running (see the root README's [Getting Started](../README.md#getting-started) — `../start.sh` brings up everything including this app).

## Structure

```
src/
├── lib/          # api.ts (gateway client), types.ts (API response shapes)
├── context/       # AuthContext (JWT/user), CartContext (in-progress order)
├── components/    # Navbar, ProtectedRoute, StatusBadge, Pipeline (saga visualization), Feedback (spinner/error/empty states)
└── pages/         # One file per route
```
