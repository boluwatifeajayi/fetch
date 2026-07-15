# Fetch — Food Delivery Platform

A microservices-based food delivery backend, inspired by Deliveroo / DoorDash. Each service is independently deployable, owns its own database, and communicates over HTTP (REST) through an API gateway.

---

## Architecture Overview

```
                          ┌─────────────────┐
                          │   API Gateway   │  :3000
                          └────────┬────────┘
                                   │
          ┌────────────────────────┼──────────────────────────┐
          │                        │                          │
   ┌──────▼──────┐        ┌────────▼───────┐        ┌────────▼────────┐
   │ auth-service│        │ order-service  │        │notification-svc │
   │   :3001     │        │    :3003       │        │     :3006       │
   │ Node/Express│        │  Node/Express  │        │  Node/Express   │
   │ TypeScript  │        │  TypeScript    │        │  TypeScript     │
   └──────┬──────┘        └────────┬───────┘        └────────┬────────┘
          │                        │                          │
   ┌──────▼──────┐        ┌────────▼───────┐        ┌────────▼────────┐
   │  restaurant │        │driver-matching │        │ payment-service │
   │  service    │        │  service       │        │    :3005        │
   │   :3002     │        │    :3004       │        │  Python/FastAPI │
   │Python/FastAPI│       │ Python/FastAPI │        └─────────────────┘
   └─────────────┘        └────────────────┘

                          ┌─────────────────┐
                          │   PostgreSQL    │  :5432
                          │  (shared host)  │
                          └─────────────────┘
```

---

## Services

| Service | Stack | Port | Database |
|---|---|---|---|
| `gateway` | Node.js / Express / TS | `3000` | — |
| `auth-service` | Node.js / Express / TS | `3001` | `auth_db` |
| `restaurant-service` | Python / FastAPI | `3002` | `restaurant_db` |
| `order-service` | Node.js / Express / TS | `3003` | `order_db` |
| `driver-matching-service` | Python / FastAPI | `3004` | `driver_db` |
| `payment-service` | Python / FastAPI | `3005` | `payment_db` |
| `notification-service` | Node.js / Express / TS | `3006` | — |

### Infrastructure

| Component | Port | Notes |
|---|---|---|
| PostgreSQL 16 | `5432` | Shared host, per-service DBs via `init.sql` |

---

## Service Architecture

### Node.js / Express / TypeScript Services
(`auth-service`, `order-service`, `notification-service`)

```
{service}/
├── src/
│   ├── routes/         # Route definitions only — no logic
│   ├── controllers/    # Req/res handling, delegates to services
│   ├── services/       # Business logic
│   ├── models/         # DB models (Sequelize / Prisma / raw pg)
│   ├── middleware/     # Auth checks, error handling, validation
│   ├── config/         # Env loading, DB connection
│   └── app.ts          # Express app setup, middleware mounting
├── server.ts           # Entrypoint — just starts the app
├── Dockerfile
├── .env.example
├── .gitignore
└── package.json
```

**Dev runner:** `pnpm run dev` (uses `tsx watch` — no build step needed)

### Python / FastAPI Services
(`restaurant-service`, `driver-matching-service`, `payment-service`)

```
{service}/
├── app/
│   ├── api/            # APIRouters (thin endpoint handlers)
│   ├── core/           # Config via pydantic BaseSettings
│   ├── models/         # SQLAlchemy models
│   ├── schemas/        # Pydantic request/response schemas
│   ├── services/       # Business logic
│   ├── db/             # Session / engine setup
│   └── main.py         # FastAPI() instance, router includes
├── Dockerfile
├── .env.example
├── .gitignore
├── requirements.txt
└── pyproject.toml
```

**Dev runner:** `uvicorn app.main:app --reload --port <PORT>`

---

## Health Endpoints

Every service exposes `GET /health`:

```json
{
  "status": "UP",
  "service": "auth-service",
  "timestamp": "2026-07-14T16:00:00.000Z",
  "uptime": 42.1
}
```

---

## Infrastructure

### PostgreSQL

Managed via Docker Compose. On first start, `infra/postgres/init.sql` creates per-service users and databases:

| Database | User |
|---|---|
| `auth_db` | `auth_user` |
| `restaurant_db` | `restaurant_user` |
| `order_db` | `order_user` |
| `driver_db` | `driver_user` |
| `payment_db` | `payment_user` |

```bash
# Start postgres
docker compose up -d postgres

# Connect
docker exec -it fetch-postgres psql -U postgres
```

---

## Getting Started

### Prerequisites
- Node.js 20+ and pnpm 8+
- Python 3.11+
- Docker Desktop

### Run a Node.js service locally

```bash
cd services/auth-service   # or order-service / notification-service
pnpm install
cp .env.example .env
pnpm run dev
```

### Run a Python service locally

```bash
cd services/restaurant-service   # or driver-matching-service / payment-service
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 3002
```

### Start infrastructure

```bash
docker compose up -d postgres
```

---

## Project Structure

```
fetch/
├── services/
│   ├── auth-service/            # Node/TS — :3001
│   ├── restaurant-service/      # Python/FastAPI — :3002
│   ├── order-service/           # Node/TS — :3003
│   ├── driver-matching-service/ # Python/FastAPI — :3004
│   ├── payment-service/         # Python/FastAPI — :3005
│   └── notification-service/    # Node/TS — :3006
├── gateway/                     # API Gateway — :3000
├── infra/
│   └── postgres/
│       └── init.sql             # Per-service DB and user setup
├── .github/
│   └── workflows/               # Per-service CI (path-filtered)
├── docker-compose.yml
└── README.md
```
