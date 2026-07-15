# Payment Service

A payment microservice built using Python and FastAPI.

## Ports
- Local Execution: `3005`
- Docker Container: `3005`

## Setup & Running Local

1. Create and activate virtual environment:
   ```bash
   python3 -m venv .venv
   source .venv/bin/activate
   ```

2. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```

3. Copy `.env.example` to `.env` and update configuration if needed:
   ```bash
   cp .env.example .env
   ```

4. Start the shared Postgres container from the repo root (creates `payment_db` via `infra/postgres/init.sql`):
   ```bash
   docker compose up -d postgres
   ```

5. Apply migrations:
   ```bash
   alembic upgrade head
   ```

6. Run the development server:
   ```bash
   uvicorn app.main:app --reload --port 3005
   ```

### Changing the schema

Same as restaurant-service — Alembic instead of `create_all()`. After
editing a model in `app/models/`:
```bash
alembic revision --autogenerate -m "describe the change"
alembic upgrade head
```

## Stripe integration is stubbed

`app/services/stripe_client.py` fakes every Stripe call (`create_payment_intent`,
`create_refund`) — both always "succeed," with no real charge, card, or
failure path. `payment_service.py` never touches the Stripe SDK or API
shape directly, only these two functions, so wiring in the real
`stripe` package later means rewriting `stripe_client.py` — nothing else
in the service needs to change. See the TODO in
`app/services/payment_service.py::create_transaction` for what a real
integration would additionally need (webhook-based async confirmation,
handling declines, etc).

## Scope for this phase

Like driver-matching-service, no auth on these endpoints — nothing in the
spec called out an auth requirement here, and `Transaction`/`Refund` have
no `userId` to check a caller's identity against.

## Endpoints
- **Health Check**: `GET /health`
- **Create Payment**: `POST /payments` — `{ order_id, amount }` → creates a transaction (stub Stripe call, always "succeeded")
- **Get Payment**: `GET /payments/{order_id}`
- **Refund**: `POST /payments/{id}/refund` — `{ amount, reason }`, where `{id}` is the transaction id
