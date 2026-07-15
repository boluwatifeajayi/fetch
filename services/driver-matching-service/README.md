# Driver Matching Service

A driver matching microservice built using Python and FastAPI.

## Ports
- Local Execution: `3004`
- Docker Container: `3004`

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

4. Start the shared Postgres container from the repo root (creates `driver_db` via `infra/postgres/init.sql`):
   ```bash
   docker compose up -d postgres
   ```

5. Apply migrations:
   ```bash
   alembic upgrade head
   ```

6. Run the development server:
   ```bash
   uvicorn app.main:app --reload --port 3004
   ```

### Changing the schema

Same as restaurant-service — Alembic instead of `create_all()`, so changes
are versioned. After editing a model in `app/models/`:
```bash
alembic revision --autogenerate -m "describe the change"
alembic upgrade head
```

## Scope for this phase

This service is deliberately minimal — it exists, is callable, and owns its
own DB and models correctly, but:
- **No auth.** Unlike restaurant-service and order-service, no endpoint here
  is behind auth-service's JWT verification. There's no `owner_id`/`userId`
  on `Driver` to attach a caller's identity to, and nothing in the spec for
  this service called out an auth requirement per endpoint (both did for
  the other two). Add it the same way (fetch + cache auth-service's public
  key, `requireAuth`-equivalent dependency) once there's an actual driver
  identity/role model to check ownership against.
- **No nearest-driver logic.** `POST /assignments` just grabs the first
  available driver — see the TODO in `app/services/assignment_service.py`
  for what real (distance-based) matching would need.
- **No validation against order-service.** `order_id` is stored as-is,
  trusting the caller; not checked via an HTTP call the way order-service
  checks restaurant-service.

## Endpoints
- **Health Check**: `GET /health`
- **Register Driver**: `POST /drivers` — `{ name, vehicle_type, current_lat, current_lng }`
- **Update Driver Location**: `PATCH /drivers/{id}/location` — `{ current_lat, current_lng }`
- **List Available Drivers**: `GET /drivers/available`
- **Create Assignment**: `POST /assignments` — `{ order_id }`. Naive stub: assigns the first available driver, marks them unavailable. 409 if none are available.
- **Get Assignment**: `GET /assignments/{order_id}`
