# Restaurant Service

A restaurant microservice built using Python and FastAPI.

## Ports
- Local Execution: `3002`
- Docker Container: `3002`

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

4. Start the shared Postgres container from the repo root (creates `restaurant_db` via `infra/postgres/init.sql`):
   ```bash
   docker compose up -d postgres
   ```

5. Apply migrations:
   ```bash
   alembic upgrade head
   ```

6. Make sure auth-service is running (this service fetches and caches its
   RS256 public key at startup — see `AUTH_SERVICE_URL` in `.env`):
   ```bash
   uvicorn app.main:app --reload --port 3002
   ```

### Changing the schema

This service uses Alembic instead of `Base.metadata.create_all()` so schema
changes are versioned and reviewable, not just whatever the models currently
look like. After editing a model in `app/models/`:
```bash
alembic revision --autogenerate -m "describe the change"
alembic upgrade head
```

## Auth

Endpoints marked "auth required" expect `Authorization: Bearer <token>` with
a JWT issued by auth-service. This service verifies it locally (RS256,
public key cached at startup) — it never calls auth-service per-request.

## Endpoints
- **Health Check**: `GET /health`
- **Create Restaurant** (auth required): `POST /restaurants`
- **List Restaurants**: `GET /restaurants?cuisine_type=&is_active=`
- **Get Restaurant**: `GET /restaurants/{id}`
- **Update Restaurant** (auth required, owner only): `PATCH /restaurants/{id}`
- **Add Menu Item** (auth required, owner only): `POST /restaurants/{id}/menu-items`
- **List Menu Items**: `GET /restaurants/{id}/menu-items`
- **Update Menu Item** (auth required, owner only): `PATCH /menu-items/{id}`
- **Menu Item Availability** (public, used by order-service): `GET /menu-items/{id}/availability`
