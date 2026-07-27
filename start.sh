#!/usr/bin/env bash
# Starts the whole Fetch platform for local dev: Postgres, then auth-service
# (every other service fetches its RS256 public key at boot and fails fast
# if it can't), then the rest of the backends, then the gateway.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_DIR="$ROOT_DIR/logs"
mkdir -p "$LOG_DIR"

PIDS=()

cleanup() {
  echo
  echo "==> Stopping services..."
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" >/dev/null 2>&1 || true
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

wait_for_http() {
  local url="$1" name="$2" tries="${3:-40}"
  for ((i = 1; i <= tries; i++)); do
    if curl -sf "$url" >/dev/null 2>&1; then
      echo "    $name is up ($url)"
      return 0
    fi
    sleep 1
  done
  echo "    ERROR: $name never became healthy at $url — check $LOG_DIR/${name}.log" >&2
  exit 1
}

start_node() {
  local name="$1" dir="$2" script="${3:-dev}"
  (
    cd "$dir"
    exec pnpm run "$script"
  ) >>"$LOG_DIR/$name.log" 2>&1 &
  PIDS+=("$!")
  echo "    $name started (pid $!, log: logs/$name.log)"
}

start_python() {
  local name="$1" dir="$2" port="$3" module="${4:-app.main:app}"
  (
    cd "$dir"
    exec .venv/bin/uvicorn "$module" --host 0.0.0.0 --port "$port" --reload
  ) >>"$LOG_DIR/$name.log" 2>&1 &
  PIDS+=("$!")
  echo "    $name started (pid $!, log: logs/$name.log)"
}

echo "==> [1/7] Starting Postgres, Redis, RabbitMQ, Jaeger, the OTel Collector, Prometheus, Grafana, and infra exporters"
docker compose -f "$ROOT_DIR/docker-compose.yml" up -d \
  postgres redis rabbitmq jaeger otel-collector prometheus grafana \
  postgres-exporter redis-exporter cadvisor
for ((i = 1; i <= 30; i++)); do
  if docker exec fetch-postgres pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! docker exec fetch-postgres pg_isready -U postgres >/dev/null 2>&1; then
  echo "    ERROR: Postgres never became ready" >&2
  exit 1
fi
echo "    Postgres is up"

for ((i = 1; i <= 30; i++)); do
  if docker exec fetch-redis redis-cli ping >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! docker exec fetch-redis redis-cli ping >/dev/null 2>&1; then
  echo "    ERROR: Redis never became ready" >&2
  exit 1
fi
echo "    Redis is up"

for ((i = 1; i <= 60; i++)); do
  if docker exec fetch-rabbitmq rabbitmq-diagnostics -q ping >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! docker exec fetch-rabbitmq rabbitmq-diagnostics -q ping >/dev/null 2>&1; then
  echo "    ERROR: RabbitMQ never became ready" >&2
  exit 1
fi
echo "    RabbitMQ is up (management UI: http://localhost:15672, guest/guest)"

wait_for_http "http://localhost:13133/" "otel-collector" 30
echo "    Jaeger UI: http://localhost:16686"

wait_for_http "http://localhost:9090/-/ready" "prometheus" 30
echo "    Prometheus UI: http://localhost:9090"

wait_for_http "http://localhost:3100/api/health" "grafana" 30
echo "    Grafana UI: http://localhost:3100 (admin/admin, or just browse anonymously)"

echo "==> Verifying per-service databases exist"
# On a fresh volume, the official postgres image restarts itself once
# internally right after running init.sql — pg_isready can pass in that
# brief window before the restart. Retry each check instead of asking once.
db_exists() {
  docker exec fetch-postgres psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$1'" 2>/dev/null | grep -q 1
}
for db in auth_db restaurant_db order_db driver_db payment_db; do
  ok=0
  for ((i = 1; i <= 15; i++)); do
    if db_exists "$db"; then
      ok=1
      break
    fi
    sleep 1
  done
  if [ "$ok" = 1 ]; then
    echo "    [ok] $db"
  else
    echo "    [MISSING] $db — check infra/postgres/init.sql ran on a fresh volume" >&2
  fi
done

echo "==> [2/7] Starting auth-service (must be up before anything else)"
cd "$ROOT_DIR/services/auth-service"
if [ ! -f keys/private.pem ] || [ ! -f keys/public.pem ]; then
  echo "    generating RS256 key pair"
  mkdir -p keys
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out keys/private.pem >/dev/null 2>&1
  openssl rsa -pubout -in keys/private.pem -out keys/public.pem >/dev/null 2>&1
fi
echo "    pushing Prisma schema to auth_db"
pnpm exec prisma db push >>"$LOG_DIR/auth-service.log" 2>&1
# `db push` syncs the schema but doesn't reliably regenerate the client —
# tsx watch then fails at runtime with "Cannot find module '.prisma/client/default'".
pnpm exec prisma generate >>"$LOG_DIR/auth-service.log" 2>&1
start_node "auth-service" "$ROOT_DIR/services/auth-service"
wait_for_http "http://localhost:3001/health/live" "auth-service"

echo "==> [3/7] Pushing order-service Prisma schema to order_db"
cd "$ROOT_DIR/services/order-service"
pnpm exec prisma db push >>"$LOG_DIR/order-service.log" 2>&1
pnpm exec prisma generate >>"$LOG_DIR/order-service.log" 2>&1

echo "==> [4/7] Running Alembic migrations (restaurant, driver-matching, payment)"
for svc in restaurant-service driver-matching-service payment-service; do
  (cd "$ROOT_DIR/services/$svc" && .venv/bin/alembic upgrade head) >>"$LOG_DIR/$svc.log" 2>&1
  echo "    $svc migrated"
done

echo "==> [5/7] Starting the rest of the backends"
# Each service below is an API/worker pair: the same codebase, a
# different entry point/module, running as genuinely separate processes
# (see the README's "Workers / Process Separation" section) — the API
# handles HTTP only, the worker owns every piece of async work
# (RabbitMQ consumers, and for order-service, the outbox publisher too).
# Neither has any HTTP dependency on the other, so order doesn't matter
# between a pair, only that Postgres/RabbitMQ (already up) exist first.
start_node "order-api" "$ROOT_DIR/services/order-service" dev
start_node "order-worker" "$ROOT_DIR/services/order-service" worker
start_node "notification-api" "$ROOT_DIR/services/notification-service" dev
start_node "notification-worker" "$ROOT_DIR/services/notification-service" worker
start_python "restaurant-service" "$ROOT_DIR/services/restaurant-service" 3002
start_python "driver-api" "$ROOT_DIR/services/driver-matching-service" 3004
start_python "driver-worker" "$ROOT_DIR/services/driver-matching-service" 3014 app.worker_main:app
start_python "payment-api" "$ROOT_DIR/services/payment-service" 3005
start_python "payment-worker" "$ROOT_DIR/services/payment-service" 3015 app.worker_main:app

wait_for_http "http://localhost:3002/health/live" "restaurant-service"
wait_for_http "http://localhost:3003/health/live" "order-api"
wait_for_http "http://localhost:3013/health/live" "order-worker"
wait_for_http "http://localhost:3004/health/live" "driver-api"
wait_for_http "http://localhost:3014/health/live" "driver-worker"
wait_for_http "http://localhost:3005/health/live" "payment-api"
wait_for_http "http://localhost:3015/health/live" "payment-worker"
wait_for_http "http://localhost:3006/health/live" "notification-api"
wait_for_http "http://localhost:3016/health/live" "notification-worker"

echo "==> [6/7] Starting gateway"
start_node "gateway" "$ROOT_DIR/gateway"
wait_for_http "http://localhost:3000/health/live" "gateway"

echo "==> [7/7] Starting frontend"
if [ ! -f "$ROOT_DIR/frontend/.env" ]; then
  cp "$ROOT_DIR/frontend/.env.example" "$ROOT_DIR/frontend/.env"
fi
start_node "frontend" "$ROOT_DIR/frontend"
wait_for_http "http://localhost:5173/" "frontend"

echo
echo "All services are up."
echo "Frontend: http://localhost:5173"
echo "Gateway:  http://localhost:3000"
echo "Logs: $LOG_DIR/<service>.log"
echo "Press Ctrl+C to stop everything."
wait
