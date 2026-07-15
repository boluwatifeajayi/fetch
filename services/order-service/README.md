# Order Service

An order microservice built using Node.js, Express, and TypeScript.

## Ports
- Local Execution: `3003`
- Docker Container: `3003`

## Setup & Running Local

1. Install dependencies:
   ```bash
   pnpm install
   ```

2. Copy `.env.example` to `.env` and update configuration if needed:
   ```bash
   cp .env.example .env
   ```

3. Start the shared Postgres container from the repo root (creates `order_db` via `infra/postgres/init.sql`):
   ```bash
   docker compose up -d postgres
   ```

4. Generate the Prisma client and push the schema to `order_db`:
   ```bash
   pnpm exec prisma generate
   pnpm exec prisma db push
   ```
   (Using `db push` rather than `migrate dev` for the same reason as
   auth-service and restaurant-service: `order_user` doesn't have
   `CREATEDB` on the shared Postgres, which `migrate dev` needs for its
   shadow database. No migration history yet at this stage.)

5. Make sure auth-service and restaurant-service are running — this
   service fetches and caches auth-service's RS256 public key at startup
   (`AUTH_SERVICE_URL`), and calls restaurant-service synchronously when
   creating an order (`RESTAURANT_SERVICE_URL`):
   ```bash
   pnpm run dev
   ```

6. Build for production:
   ```bash
   pnpm run build
   ```

7. Start production build:
   ```bash
   pnpm run start
   ```

## Docker / ESM notes

This service's `package.json` has `"type": "module"` (matching `tsconfig.json`'s
`NodeNext` module setting, which already assumed ESM-style relative imports).
Two things depend on this:
- Top-level `await` in `server.ts` (used to fetch auth-service's public key
  before listening) is only legal in real ESM.
- `@prisma/client`'s generated exports aren't reliably statically-analyzable
  as named CJS exports under Node's ESM loader, so this service always
  imports it as `import pkg from '@prisma/client'; const { X } = pkg;`
  rather than `import { X } from '@prisma/client'` — the latter throws
  `SyntaxError: Named export 'X' not found` under plain `node dist/server.js`
  (masked locally by `tsx`, which is more lenient — this only surfaces once
  you actually run the compiled output, e.g. in Docker).

The Dockerfile also does **not** run `pnpm prune --prod`: pnpm doesn't treat
`prisma generate`'s output as part of `@prisma/client`'s tracked package
content, so pruning deletes it and the container crashes at startup with
`Cannot find module '.prisma/client/default'`. Keeping devDependencies in
the image is the simple tradeoff for now.

## Auth

Endpoints below expect `Authorization: Bearer <token>` with a JWT issued by
auth-service. Verified locally (RS256, public key cached at startup) — no
per-request call to auth-service.

## Endpoints
- **Health Check**: `GET /health`
- **Create Order** (auth required): `POST /orders` — `{ restaurantId, items: [{ menuItemId, name, quantity }] }`. Calls restaurant-service to verify each item is available and to get its current price; rejects the whole order (422) if anything is unavailable.
- **List My Orders** (auth required): `GET /orders`
- **Get Order** (auth required, owner only): `GET /orders/{id}`
- **Update Order Status** (auth required): `PATCH /orders/{id}/status` — `{ status }`, validated against the order status state machine (see `src/services/order-status.state-machine.ts`)
