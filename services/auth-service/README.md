# Auth Service

An authentication microservice built using Node.js, Express, and TypeScript.

## Ports
- Local Execution: `3001`
- Docker Container: `3001`

## Setup & Running Local

1. Install dependencies:
   ```bash
   pnpm install
   ```

2. Copy `.env.example` to `.env` and update configuration if needed:
   ```bash
   cp .env.example .env
   ```

3. Generate the RS256 key pair (see below) if `keys/private.pem` and `keys/public.pem` don't already exist.

4. Start the shared Postgres container from the repo root (creates `auth_db` via `infra/postgres/init.sql`):
   ```bash
   docker compose up -d postgres
   ```

5. Push the Prisma schema to `auth_db` (no migration history yet — see note below):
   ```bash
   pnpm exec prisma db push
   ```

6. Run in development mode:
   ```bash
   pnpm run dev
   ```

7. Build for production:
   ```bash
   pnpm run build
   ```

8. Start production build:
   ```bash
   pnpm run start
   ```

> **Note:** `prisma migrate dev` needs `CREATEDB` on the DB role to create
> its shadow database, which `auth_user` doesn't have in the shared
> `infra/postgres/init.sql`. Using `db push` for now instead — fine for
> this stage, but means there's no migration history yet. Switch to
> `migrate dev`/`migrate deploy` once real migrations are needed.

## Generating the RS256 key pair

Auth uses RS256 (asymmetric) JWTs: this service holds the private key and
signs tokens; every other service verifies using only the public key
(fetched from `GET /auth/public-key`) and never sees the private key. This
means a compromise of another service can never be used to forge tokens.

Keys live in `keys/` and are **git-ignored** — they're per-environment and
must never be committed. On a fresh clone, generate a local pair with:

```bash
mkdir -p keys
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out keys/private.pem
openssl rsa -pubout -in keys/private.pem -out keys/public.pem
```

`.env` already points at `keys/private.pem` / `keys/public.pem` via
`JWT_PRIVATE_KEY_PATH` / `JWT_PUBLIC_KEY_PATH` — no further config needed.
The server fails fast on startup with a clear error if either file is
missing.

In a real deployment these would come from a secrets manager (e.g. AWS
Secrets Manager / Vault), not the filesystem — this setup is for local dev.

## Endpoints
- **Health Check**: `GET /health`
- **Signup**: `POST /auth/signup` — `{ email, password, firstName, lastName }` → `201` with `{ user, token }`
- **Login**: `POST /auth/login` — `{ email, password }` → `200` with `{ user, token }`
- **Public Key**: `GET /auth/public-key` — returns the RS256 public key in PEM format, for other services to fetch and cache to verify JWTs independently
