# Fetch: Event-Driven Microservices Platform

A polyglot microservices system built around distributed-transaction correctness. Six independently deployable services, each owning its own PostgreSQL database, communicating over REST through an API gateway with RS256-signed JWTs verified independently at every service boundary, and a choreographed saga coordinating order, payment and driver assignment over RabbitMQ.

Order fulfilment is the problem domain. The engineering focus is what sits underneath it: idempotency keys, the inbox pattern, dead letter queues, retries and circuit breakers for failure isolation, end-to-end OpenTelemetry tracing to Jaeger with metrics to Prometheus and Grafana, and a Kubernetes deployment with horizontal and vertical autoscaling provisioned as Infrastructure as Code in Terraform.

Built in deliberate hardening phases rather than all at once: structured observability, timeouts and retries, Redis caching, async messaging, then the saga, then the migration to Kubernetes and Terraform.

---

## Architecture Overview

```
                                   ┌─────────────────┐
                                   │   API Gateway   │  :3000
                                   └────────┬────────┘
                                            │  HTTP, X-Request-ID generated/forwarded
          ┌───────────────┬─────────────────┼──────────────────┬──────────────────┐
          │               │                 │                  │                  │
   ┌──────▼──────┐ ┌──────▼───────┐ ┌───────▼───────┐  ┌───────▼────────┐ ┌───────▼─────────┐
   │ auth-service│ │restaurant-svc│ │ order-service │  │driver-matching  │ │payment-service  │
   │   :3001     │ │   :3002      │ │    :3003      │  │    :3004        │ │    :3005        │
   │ Node/Express│ │Python/FastAPI│ │ Node/Express  │  │ Python/FastAPI  │ │ Python/FastAPI  │
   └──────┬──────┘ └──────┬───────┘ └───┬───────┬───┘  └────────┬────────┘ └────────┬────────┘
          │               │             │       │               │                   │
          │        ┌──────▼──────┐      │       │   RabbitMQ topic exchange         │
          │        │Redis (cache)│      │       │      "saga-events"                │
          │        │  :6379      │      │       │  (see Async Messaging below)      │
          │        └─────────────┘      │       └───────────────┴───────────────────┘
          │                             │ retries + circuit breaker
          │                             │ (order → restaurant only)
          │                     ┌───────▼────────────┐
          │                     │ notification-service│  :3006
          │                     │    Node/Express      │  (also a RabbitMQ consumer)
          │                     └──────────────────────┘
          │
   ┌──────▼──────────────────────────────────────────┐
   │                    PostgreSQL 16                  │  :5432
   │   auth_db · restaurant_db · order_db · driver_db  │
   │              · payment_db (shared host)           │
   └────────────────────────────────────────────────────┘
```

Every service is a saga/messaging participant potential, but only the ones that actually publish or consume today are wired up — see [Async Messaging & the Order Saga](#async-messaging--the-order-saga) below.

### Kubernetes Deployment Architecture

The diagram above is the logical service view; this is how it actually runs since the migration to Kubernetes (see `k8s/`) — every service, database, and piece of infra as a cluster-native resource, fronted by an Ingress instead of host ports.

```mermaid
flowchart TD
    WEB["Web & Mobile Clients<br/><i>Customers, restaurants, and drivers</i>"]

    WEB -->|HTTPS| ING

    subgraph K8s["Kubernetes Cluster · Platform Layer"]
        direction TB

        subgraph Edge["Edge"]
            ING["Ingress Controller<br/><i>Routes external traffic into the cluster</i>"]
            GW["API Gateway<br/><i>Single entry point for client requests</i>"]
            ING --> GW
        end

        subgraph App["Application Layer — Polyglot Microservices (Node.js · TypeScript · Python · FastAPI)"]
            AUTH["Auth Service<br/><i>Issues and validates JWT access tokens</i>"]
            REST["Restaurant Service<br/><i>Owns menus and restaurant data</i>"]
            ORDER["Order Service<br/><i>Owns order lifecycle, starts sagas</i>"]
            PAY["Payment Service<br/><i>Processes payments, emits payment events</i>"]
            DRIVER["Driver Matching Service<br/><i>Assigns the best available driver</i>"]
            NOTIF["Notification Service<br/><i>Sends customer and driver updates</i>"]
        end

        GW -->|REST / HTTP| AUTH
        GW --> REST
        GW --> ORDER
        GW --> PAY
        GW --> DRIVER
        GW --> NOTIF

        subgraph Data["Data Layer — Database per Service"]
            AUTHDB[("Auth DB<br/>PostgreSQL")]
            RESTDB[("Restaurant DB<br/>PostgreSQL")]
            REDIS[("Redis<br/>Fast cache for hot restaurant data")]
            ORDERDB[("Order DB<br/>PostgreSQL")]
            PAYDB[("Payment DB<br/>PostgreSQL")]
            DRIVERDB[("Driver DB<br/>PostgreSQL")]
            NOTIFDB[("Notification DB<br/>PostgreSQL")]
        end

        AUTH --> AUTHDB
        REST --> RESTDB
        REST --> REDIS
        ORDER --> ORDERDB
        PAY --> PAYDB
        DRIVER --> DRIVERDB
        NOTIF --> NOTIFDB

        subgraph Msg["Messaging Layer"]
            MQ["RabbitMQ<br/><i>Asynchronous event backbone</i>"]
            SAGA["Saga Pattern — Choreography<br/><i>Event-driven distributed transactions</i>"]
            WORKERS["Background Workers<br/><i>Consume events for long-running work</i>"]
            MQ --> SAGA
            MQ -->|events| WORKERS
        end

        ORDER -.->|publish / consume| MQ
        PAY -.->|publish / consume| MQ
        DRIVER -.->|publish / consume| MQ
        NOTIF -.->|publish / consume| MQ

        subgraph Obs["Observability Layer"]
            OTEL["OpenTelemetry Collector<br/><i>Central pipeline for traces, metrics, logs</i>"]
            PROM["Prometheus<br/><i>Stores and queries service metrics</i>"]
            JAEGER["Jaeger<br/><i>Distributed request tracing</i>"]
            GRAF["Grafana<br/><i>Visualizes metrics and operational health</i>"]
            OTEL --> PROM --> GRAF
            OTEL --> JAEGER
        end

        AUTH -.->|OTLP: traces · metrics · logs| OTEL
        ORDER -.-> OTEL
        PAY -.-> OTEL
        DRIVER -.-> OTEL
        NOTIF -.-> OTEL

        CAP["<b>Platform Capabilities</b><br/>Deployments · StatefulSets · Services · HPA · Requests &amp; Limits<br/>ConfigMaps · Secrets · Persistent Volumes<br/>Helm · Kustomize · Argo CD GitOps<br/><i>Declarative delivery, autoscaling and self-healing</i>"]
    end
```

---

## Services

Four of these are actually two processes each — an **API** (HTTP only) and a **worker** (every piece of async work: RabbitMQ consumers, and for order-service, the outbox publisher too) — same codebase, different entry point/command, run and scaled independently. See [Workers: API / Worker Process Separation](#workers-api--worker-process-separation) for why and how.

| Service | Stack | API Port | Worker Port | Database | RabbitMQ |
|---|---|---|---|---|---|
| `gateway` | Node.js / Express / TS | `3000` | — | — | — |
| `auth-service` | Node.js / Express / TS | `3001` | — | `auth_db` | — |
| `restaurant-service` | Python / FastAPI | `3002` | — | `restaurant_db` | — |
| `order-service` | Node.js / Express / TS | `3003` | `3013` | `order_db` | worker publishes `order.*`, consumes `driver.assigned`, `payment.refunded` |
| `driver-matching-service` | Python / FastAPI | `3004` | `3014` | `driver_db` | worker consumes `payment.succeeded`, publishes `driver.*` |
| `payment-service` | Python / FastAPI | `3005` | `3015` | `payment_db` | worker consumes `order.created`, `driver.assignment_failed`, publishes `payment.*` |
| `notification-service` | Node.js / Express / TS | `3006` | `3016` | — | worker consumes `order.created`, `order.confirmed`, `order.cancelled` |
| `frontend` | React / TS / Vite | `5173` | — | — | — |

### Infrastructure

| Component | Port | Notes |
|---|---|---|
| PostgreSQL 16 | `5432` | Shared host, per-service DBs via `init.sql` |
| Redis 7 | `6379` | Cache-aside for restaurant details / menu items |
| RabbitMQ 4 (management) | `5672` (AMQP) / `15672` (UI) | Management UI at `http://localhost:15672` (`guest`/`guest`) — watch queues fill and drain live |

> **Known gap:** `auth-service` isn't containerized in `docker-compose.yml` yet — every other service's `AUTH_SERVICE_URL` points at it assuming it's reachable on the docker network, but there's no `auth-service` entry in the compose file. Run it locally alongside `docker compose up` for now (see [Getting Started](#getting-started)), or add the missing service block if you containerize it.

---

## Cross-Cutting Concerns

These four are implemented consistently across every service that needs them — not bolted onto one.

### Observability

Every request gets a UUID request ID (generated at the gateway, or wherever a request first lands if hit directly), forwarded via the `X-Request-ID` header to every downstream HTTP call **and** carried in RabbitMQ message headers — so a single customer request can be traced through the whole saga, sync or async, by grepping one ID.

Every service logs structured JSON instead of `console.log`/print statements:
```json
{"service": "order-service", "requestId": "8f72a1f2-...", "level": "info", "message": "order created", "orderId": "..."}
```
- **Node** (gateway, auth, order, notification): [Pino](https://github.com/pinojs/pino), with a request-scoped child logger (`req.log`) bound to the current `requestId`.
- **Python** (restaurant, driver-matching, payment): stdlib `logging` with a custom JSON formatter, backed by a `contextvars.ContextVar` set per-request/per-message so any `logging.getLogger(__name__).info(...)` anywhere in the call stack picks up the right `requestId` automatically.

`requestId` answers "which log lines belong to this request" by grepping a string. It doesn't answer "how long did each step take, in what order, with what parent/child relationship" — that's what distributed tracing (below) is for.

### Distributed Tracing (OpenTelemetry)

Every service (gateway, order-service, payment-service, driver-matching-service, notification-service, and order-service's outbox-publisher as its own node) exports [OpenTelemetry](https://opentelemetry.io/) spans over OTLP/HTTP to a **Collector**, which forwards them to **Jaeger**:

```
services (host) --OTLP/HTTP:4318--> otel-collector --OTLP/gRPC:4317--> jaeger --UI:16686
```

Both run in `docker-compose.yml` alongside Postgres/Redis/RabbitMQ, brought up by `start.sh`. Jaeger's UI is at **http://localhost:16686**.

**Deliberately no auto-instrumentation.** `@opentelemetry/auto-instrumentations-node` and `opentelemetry-instrumentation-fastapi`/`-sqlalchemy` exist and would cover HTTP/DB spans with near-zero code, but this codebase runs real ESM (`"type": "module"` everywhere) where require-patching auto-instrumentation is fragile and version-sensitive, and — same reasoning already applied to the retry/backoff helper — the point of this project is understanding what's actually happening, not flipping on a black box. Every span here (HTTP handlers, RabbitMQ publish/consume, the specific DB writes on the order-lifecycle path) is created explicitly:

- **HTTP**: a small Express/Starlette middleware in every service starts a span per request, extracting any incoming `traceparent` header first so it becomes a *child* span rather than a new root — except the gateway, which deliberately never extracts (every request hitting the edge of the system starts a fresh trace).
- **RabbitMQ**: every `publish_event()`/`publish()` call injects the current span's W3C `traceparent` into the AMQP message headers (alongside the existing `x-request-id` header); every consumer extracts it back out and starts its own span as that span's child. This is what turns "five separate processes reacting to messages" into one continuous trace in Jaeger, instead of five disconnected ones.
- **The Outbox pattern's async gap**: `order.created` doesn't publish from a live span — it's written to `outbox_events` and picked up later, possibly seconds later, by a completely different OS process (the outbox-publisher) with no span left to inject from. The fix: `order.service.ts` captures the *current* trace context into a new `traceContext` column on `OutboxEvent` at construction time (deliberately not inside `payload` — that's published byte-for-byte and schema-validated with `additionalProperties: false`; trace context is transport metadata, same category as the `x-request-id` header). `poller.ts` reads it back out at actual-publish time, extracts it as the parent context, and injects its *own* span's context into the outgoing AMQP headers. This is the one part of the whole feature worth calling out — reconstructing a trace across a process boundary *and* a real time gap via a database column, not just an in-memory context.
- **Database**: spans wrap the specific writes on the order-lifecycle path — order-service's `Order`+`OutboxEvent` transaction, payment-service's transaction/refund writes, driver-matching-service's assignment write — not every query in every service.

**Verified live**: placed a real order through the gateway and queried Jaeger's API for the resulting trace. One `traceID` contained every hop with the exact expected parent/child hierarchy:

```
gateway: POST /orders (root)
└─ order-service: POST /orders
   ├─ order-service: db.order.create
   └─ order-service-outbox-publisher: outbox publish order.created
      ├─ payment-service: process order.created
      │  ├─ payment-service: db.transaction.create
      │  └─ payment-service: publish payment.succeeded
      │     └─ driver-matching-service: process payment.succeeded
      │        ├─ driver-matching-service: db.assignment.create
      │        └─ driver-matching-service: publish driver.assigned
      │           └─ order-service: process driver.assigned
      │              └─ order-service: publish order.confirmed
      │                 └─ notification-service: process order.confirmed
      └─ notification-service: process order.created   (parallel consumer of the same event)
```

Every span carries the attributes you'd want to click into: `order.id`/`event.id`, `messaging.destination`, `db.operation`, HTTP method/route/status — confirmed directly against Jaeger's API, not just assumed from the code.

### Metrics (OpenTelemetry, Prometheus)

Traces answer "what happened to this one order." Metrics answer "how is the system doing right now, in aggregate" — the two are complementary, not redundant. Every service exports OpenTelemetry metrics over the same OTLP pipeline traces use, to the same Collector, which serves them for **Prometheus** to scrape (`infra/prometheus/prometheus.yml`) — UI/query API at **http://localhost:9090**:

```
services (host) --OTLP/HTTP:4318--> otel-collector --scraped by--> prometheus:9090
```

Three instrument types, used for what they're actually for:
- **Counter** (only ever increases) — `orders_created_total`, `payments_charged_total`, `dlq_count_total`, etc. Rates and ratios are computed from these via PromQL (`rate(x[5m])`), never stored as their own metric — a stored rate goes stale the instant it's read, a query over a counter never does.
- **Gauge** (goes up and down — current state) — `outbox_backlog`, implemented as an **observable** gauge: a callback that queries `outbox_events` for the current unpublished-row count, invoked on the SDK's own export schedule. The source of truth is always "whatever's actually in the table right now," never something code increments/decrements by hand and risks drifting out of sync with reality.
- **Histogram** (a distribution) — `http_request_duration_seconds`, `saga_duration_seconds`, `matching_latency_seconds`. **Custom bucket boundaries matter here**: verified live that the SDK's default boundaries (0, 5, 10, 25 ... 10000) are tuned for millisecond-scale values — recording sub-second `_seconds` durations against those defaults collapsed everything into the first bucket or two, producing a useless histogram. Every `_seconds` histogram in this system gets explicit bucket boundaries matched to its actual scale (Prometheus's own standard sub-10-second latency buckets for HTTP/matching latency; wider 0.1s–60s buckets for `saga_duration_seconds`, since a saga is a whole multi-hop business transaction, not one request/response).

**Business metrics** (the ones a product/ops team would actually watch, owned by order-service since it's the one component that sees both the start and end of every saga): `orders_created_total`, `orders_confirmed_total`, `orders_cancelled_total`, `saga_duration_seconds`. Success rate and cancellation rate are deliberately *not* their own metric — they're PromQL ratios over the counters above (`orders_confirmed_total / orders_created_total`).

Full catalog:

| Service | Metric | Type |
|---|---|---|
| gateway | `http_requests_total`, `http_request_duration_seconds` | Counter, Histogram |
| order-service | `orders_created_total`, `orders_confirmed_total`, `orders_cancelled_total`, `saga_duration_seconds`, `http_requests_total`, `http_request_duration_seconds`, `events_published_total`, `events_consumed_total`, `inbox_duplicates_prevented_total`, `contract_validation_failures_total`, `event_schema_version_total` | Counter ×8, Histogram ×2 |
| order-service (outbox-publisher) | `outbox_backlog`, `outbox_publish_success_total`, `outbox_publish_failure_total`, `events_published_total`, `event_schema_version_total` | Gauge, Counter ×4 |
| payment-service | `payments_charged_total`, `refunds_total`, `retry_count_total`, `dlq_count_total`, `inbox_duplicates_prevented_total`, `http_requests_total`, `http_request_duration_seconds`, `events_published_total`, `events_consumed_total`, `contract_validation_failures_total`, `event_schema_version_total` | Counter ×9, Histogram |
| driver-matching-service | `assignment_success_total`, `assignment_failure_total`, `matching_latency_seconds`, `http_requests_total`, `http_request_duration_seconds`, `events_published_total`, `events_consumed_total`, `contract_validation_failures_total`, `event_schema_version_total` | Counter ×7, Histogram ×2 |
| notification-service | `notifications_sent_total`, `notifications_failed_total`, `http_requests_total`, `http_request_duration_seconds`, `events_consumed_total`, `event_schema_version_total` | Counter ×4, Histogram |
| infra (Prometheus exporters, not app code) | RabbitMQ (`rabbitmq_queue_messages_ready`, `rabbitmq_connections`, ...), PostgreSQL (`pg_stat_database_numbackends`, ...), Redis (`redis_connected_clients`, `redis_memory_used_bytes`), cAdvisor (`container_cpu_usage_seconds_total`, `container_memory_working_set_bytes`) | — |

Every `http_requests_total`/`http_request_duration_seconds` uses a normalized `route` label (`/orders/:id`, not `/orders/wowcu70ikx14qje1dep6h2nj`) — the raw resolved path was tried first and verified live to blow up cardinality (every order/driver ID became its own label value), so every service normalizes it: a regex placeholder swap for the three Node services (gateway, order-service, notification-service), Starlette's matched route template (`request.scope["route"].path`) for the two FastAPI services, which is more precise since it's the actual route definition rather than a guess.

**Verified live**, all against Prometheus's real query API, not assumed from the code:
- Placed 3 real orders (2 succeeded, 1 forced to fail by exhausting available drivers) — `orders_created_total` read back exactly `3`, `orders_confirmed_total` exactly `2`, `orders_cancelled_total` exactly `1`; `orders_confirmed_total / orders_created_total` (success rate) computed to `0.667`, matching reality
- `saga_duration_seconds` and `matching_latency_seconds` both landed in sensible, non-collapsed buckets (saga: ~1–2s, matching: tens of milliseconds) — confirming the custom bucket fix actually works in the real services, not just the throwaway script that first caught the problem
- **Gauge behavior specifically**: stopped RabbitMQ, created 2 orders (outbox writes still succeed — see the Outbox pattern above), `outbox_backlog` read `2`; restarted RabbitMQ, watched the publisher drain the backlog, `outbox_backlog` read `0` again
- `payments_charged_total`, `refunds_total`, `assignment_success_total`/`assignment_failure_total`, and `notifications_sent_total` (broken down by event type) all matched the real event counts from the same 3 orders exactly
- Redelivered a duplicate event and published a synthetic poison event directly to RabbitMQ — `inbox_duplicates_prevented_total` and `dlq_count_total` both incremented with the correct labels

### Grafana Dashboards & Alerts

Metrics sitting in Prometheus are only useful if someone's looking at them. **Grafana** (`http://localhost:3100`, anonymous viewer access — no login needed to browse) turns them into 5 dashboards that mirror Fetch's actual architecture, not a generic "CPU and memory" template. Everything is provisioned as code (`infra/grafana/provisioning/`, `infra/grafana/dashboards/`) — datasource, dashboards, and alert rules are all files Grafana reads on startup/poll, never manual UI clicks, since this environment has no browser access to click with anyway.

Two infra additions feed the last two dashboards:
- **RabbitMQ**: the `rabbitmq:4-management` image ships `rabbitmq_prometheus` enabled by default (port `15692`) — no separate exporter container. Per-queue depth (needed to tell the retry queue, DLQ, and each service's saga-events queue apart) requires `prometheus.return_per_object_metrics = true`, set via `infra/rabbitmq/rabbitmq.conf`, since the plugin's default is cluster-wide aggregates only.
- **PostgreSQL / Redis / containers**: `postgres-exporter` (connects as the admin user, so one scrape covers all 5 per-service databases), `redis-exporter`, and `cadvisor` — deliberately minimal config (no privileged mode, no extra device mounts) since Dashboard 5 is meant to stay lightweight. cAdvisor on Docker Desktop for Mac can't resolve container *names* through the VM's `docker.sock` passthrough (a known upstream limitation, not something fixable from compose) — its CPU/memory panels are grouped by raw container ID instead, with a panel description pointing at `docker ps --no-trunc` to correlate one.

| # | Dashboard | What it answers |
|---|---|---|
| 1 | **Executive Overview** | Orders created/confirmed/cancelled, success rate, average saga duration — the TV-on-the-wall view. |
| 2 | **Service Health** | Per-service p50/p95/p99 latency (gateway, order, payment, driver-matching, notification), request rate, error rate — all sliced by the `exported_job` label (see below). |
| 3 | **Messaging** | Events published/consumed per sec, retry queue usage, DLQ arrivals by category, inbox duplicates prevented, outbox backlog, queue depth, contract validation failures, poison messages by category, event schema version usage — the dashboard for an incident. |
| 4 | **Saga Dashboard** | The lifecycle funnel (created → charged → assigned → notified) as a bar gauge, average saga duration, cancellation %, refund %, and failure points broken down by reason/category — where orders actually get stuck. |
| 5 | **Infrastructure** | PostgreSQL connections per database, RabbitMQ connections/ready-messages, Redis clients/memory, container CPU/memory — kept intentionally thin, since Fetch is about distributed systems, not Kubernetes administration. |

One label quirk worth knowing before writing new panels: the OTel Collector's Prometheus exporter can't use `job` for per-service identity (Prometheus's own scrape-job name already owns that label, always `otel-collector`) — it renames the original OTLP resource's `service.name` to **`exported_job`** instead. Every per-service panel in Dashboards 2–4 groups or filters on `exported_job`, not `job`.

**Alerts (light introduction, not a full strategy)** — 3 examples in `infra/grafana/provisioning/alerting/`, one per severity tier, each routed to a different placeholder contact point (`contact-points.yaml` — real Slack webhook / email / PagerDuty integration key needed before these do anything outside a demo):

| Alert | Condition | Routes to |
|---|---|---|
| DLQ has messages | `sum(dlq_count_total) > 0` | Slack |
| Order success rate below 95% | `100 * confirmed/created < 95` for 5m | Email |
| Outbox backlog above 100 | `outbox_backlog > 100` for 1m | PagerDuty |

**Verified live** — the dashboards were made to move, not just built and trusted:
- Placed 6 real orders (3 succeeded end-to-end, 3 auto-cancelled by exhausting available drivers, 1 manually cancelled) — Dashboard 1's cards and Dashboard 4's funnel all updated to match exactly (`orders_created_total`, `orders_confirmed_total`, `payments_charged_total`, `assignment_success_total`, `notifications_sent_total{type="ORDER_CONFIRMED"}`, `refunds_total`)
- Stopped RabbitMQ, placed 5 more orders (outbox writes still succeed), `outbox_backlog` climbed 0 → 5; restarted RabbitMQ, watched it drain back to `0`
- Stopped Postgres, published a synthetic `order.created` event directly to RabbitMQ so payment-service would hit a real `OperationalError` mid-processing — `retry_count_total` incremented and the message sat in `payment-service.retry.30s` (queue depth `1`); restarted Postgres, the 30s delay elapsed, the retry queue drained back to `0`
- Published a second synthetic event with a malformed `amount` field — `dlq_count_total{category="SchemaViolation"}` incremented, and the "DLQ has messages" alert flipped from `inactive` to `pending` within one evaluation cycle
- Fired 200 concurrent requests at the gateway — `sum(rate(http_requests_total[1m]))` and Dashboard 2's p95 latency panel both moved in response within one scrape interval

### Resilience: timeouts, retries, circuit breaker

The one real synchronous inter-service call in the system — **order-service → restaurant-service**, checking menu item availability/price when placing an order — is wrapped in two layers, in this order:

```
Order Service → Circuit Breaker (opossum) → fetchWithRetry() → Restaurant Service
```

- **Timeout**: every attempt is bounded by an `AbortController` (Node, `order-service/src/utils/retry.ts`) or `httpx` timeout (Python, `restaurant-service/app/core/retry.py`) — 2 seconds per attempt by default.
- **Retry with exponential backoff**: up to 3 retries (4 attempts total) on timeout, connection error, or 5xx, with delays doubling — 100ms → 200ms → 400ms. Hand-rolled, not a library (~40 lines each), per a deliberate choice to understand it fully rather than depend on a black box. The same helper also protects the boot-time fetch of auth-service's RS256 public key in `order-service` and `restaurant-service`.
- **Circuit breaker** ([Opossum](https://github.com/nodeshift/opossum)): sits in front of the retry helper. If restaurant-service keeps failing, the breaker **opens** and every subsequent call fails instantly with a `503 ServiceUnavailableError` — no network attempt at all — instead of every order retrying 3-4 times against a dead service (a self-inflicted "retry storm"). After 30 seconds it goes **half-open**, lets one probe request through, and closes again on success.
  - Config: `errorThresholdPercentage: 50`, `volumeThreshold: 3`, `resetTimeout: 30000`.

### Caching: Redis, cache-aside

`GET /restaurants/{id}` and `GET /restaurants/{id}/menu-items` — read on every page view, changed rarely — use the textbook **cache-aside** pattern:

```
Request → Redis → found? → return
                → miss → Postgres → store in Redis (5 min TTL) → return
```

Writes (`PATCH /restaurants/{id}`, create/update menu items) invalidate the relevant cache key immediately, so an update is visible right away rather than waiting out the TTL. Deliberately **not** cached: the order-service availability/price check — that must always be live, never minutes-stale.

The cache is treated as a pure optimization, not a dependency: every function in `restaurant-service/app/core/cache.py` fails open (falls back to Postgres, logs a warning) on any Redis error — a Redis outage degrades the service back to "always hits Postgres," it never breaks it.

### Rate Limiting (Gateway, Redis, sliding window)

Every request hits the gateway before it reaches a downstream service, so that's where rate limiting lives — one shared policy layer instead of duplicating limiter logic across 6 backends. Backed by its own Redis keyspace (`REDIS_URL` DB 1 — separate from restaurant-service's cache on DB 0, so nothing shared or accidentally invalidated between them).

**Sliding window, not fixed window**: a naive fixed-window counter (reset every N seconds) lets a client burst up to 2x its limit by timing requests around the reset boundary. Instead, every accepted request becomes a member of a Redis sorted set (`ZADD`, scored by its own timestamp); each check first evicts anything older than the window (`ZREMRANGEBYSCORE`) then counts what's left (`ZCARD`) — the window continuously slides with wall-clock time, no boundary to game. The whole evict-count-conditionally-add sequence runs as one Lua script (`EVAL`), not four separate round trips, so it's atomic: two concurrent requests from the same client can't both read "4 of 5 used" and both get admitted.

**Route policies, not one global number** (`gateway/src/middleware/rate-limit.ts`), matched top-to-bottom by path + method:

| Rule | Match | Limit |
|---|---|---|
| `auth-write` | `POST /auth/login`, `POST /auth/signup` | 10 / 60s — these are brute-force targets |
| `orders-write` | `POST /orders` | 20 / 60s — a write with real downstream cost, kicks off the whole saga |
| `default` | everything else | 100 / 60s |

`/health/*` is deliberately mounted *before* the rate limiter in `app.ts` — orchestrators poll liveness/readiness frequently, and throttling those would turn a Redis blip into a false "unhealthy" signal.

Client identity is IP (`req.ip`) — good enough for this project; a real authenticated system would key on user ID or API key instead, since IP is shared by everyone behind the same NAT. No `trust proxy` setting: the gateway is the first hop in this deployment, so `req.ip` is the genuine peer address, not a spoofable header.

**Fail open on a Redis outage** — a rate limiter that takes the gateway down when its own backing store hiccups is worse than no rate limiter at all. The Redis client (`gateway/src/config/redis.ts`) is configured with `enableOfflineQueue: false` and `maxRetriesPerRequest: 1` specifically so a command issued during an outage rejects immediately instead of hanging — `rate-limit.ts` catches that rejection, lets the request through, logs a warning, and increments `rate_limiter_fail_open_total{rule}` (deliberately a separate counter from `rate_limit_rejected_total{rule}` — one means "clients are being throttled as designed," the other means "throttling isn't happening at all right now," and an operator needs to tell those apart at a glance). The client keeps retrying its own reconnection in the background, so rate limiting resumes on its own once Redis comes back — no restart needed.

**Verified live**, all against the real gateway and a real Redis instance:
- Sent 5 requests to a generic route (default rule, limit 100) — all `200`, `ZCARD` on the Redis key read back exactly `5`
- Sent 15 `POST /auth/login` requests (limit 10) — the first 10 succeeded, the last 5 came back `429` with `Retry-After: 60` and a JSON body naming the rule and limit; `rate_limit_rejected_total{rule="auth-write"}` read back exactly `5`
- Waited out the full 60s window (confirmed via the Redis key's `TTL` reaching `0`, i.e. actually expiring, not just assumed) — the next request succeeded again
- Stopped Redis and sent 20 more requests to the same rate-limited route (well over its limit of 10) — all 20 succeeded, each logged `"rate limiter: Redis unavailable, failing open"`, and `rate_limiter_fail_open_total{rule="auth-write"}` read back exactly `20`
- Restarted Redis — rate limiting resumed automatically on the very next request (first 10 succeeded, the 11th–15th came back `429`), no gateway restart involved
- Confirmed `POST /orders` and `GET /orders/:id` land in different buckets (`orders-write` vs `default`) — method-aware matching, not just path matching

### Async Messaging & the Order Saga

`order-service`, `payment-service`, `driver-matching-service`, and `notification-service` are wired together over a single durable RabbitMQ topic exchange, **`saga-events`**, using the **Saga pattern — choreography style**: no central orchestrator, each service reacts to the previous step's event and publishes its own next event.

**Node** client: [amqplib](https://github.com/amqp-node/amqplib) v2, using its built-in `{ recovery: true }` auto-reconnect (exponential backoff + jitter).
**Python** client: [aio-pika](https://github.com/mosquito/aio-pika)'s `connect_robust`, which automatically re-declares exchanges/queues/bindings/consumers after a reconnect.
Both are "side effect, not a dependency": connecting happens in the background, never blocks server startup, and a broker outage never fails the HTTP request that triggered a publish — it just logs a warning and skips.

**Happy path:**
```
order-service     create order (PENDING)   → publish order.created
payment-service   charge                    → publish payment.succeeded
driver-matching   assign a driver           → publish driver.assigned
order-service     mark CONFIRMED            → publish order.confirmed
```

**Failure path** (e.g. no drivers available):
```
driver-matching   assignment fails          → publish driver.assignment_failed
payment-service   compensating refund       → publish payment.refunded
order-service     mark CANCELLED            → publish order.cancelled
```

`notification-service` consumes `order.created`, `order.confirmed`, and `order.cancelled`, so the customer hears about every outcome, not just the initial placement.

| Routing key | Published by | Consumed by |
|---|---|---|
| `order.created` | order-service | payment-service, notification-service |
| `payment.succeeded` | payment-service | driver-matching-service |
| `payment.failed` | payment-service | *(not currently consumed — reserved)* |
| `driver.assigned` | driver-matching-service | order-service |
| `driver.assignment_failed` | driver-matching-service | payment-service |
| `payment.refunded` | payment-service | order-service |
| `order.confirmed` | order-service | notification-service |
| `order.cancelled` | order-service | notification-service |

### Reliability: Outbox, Inbox, Retries, and Dead Letters

At-least-once delivery over RabbitMQ creates two problems basic pub/sub doesn't solve on its own: **dual writes** (did the DB commit *and* the publish both happen?) and **duplicate delivery** (have I already handled this exact event?). Both are addressed explicitly rather than hoped away:

- **Transactional Outbox** (order-service, `order.created`): placing an order writes the `Order`/`OrderItem` rows and an `outbox_events` row in the *same* Postgres transaction — there is no direct publish from the request handler, so a RabbitMQ outage can never affect order creation. A separate `outbox-publisher` process (`pnpm run outbox-publisher`, its own RabbitMQ connection) polls `outbox_events` every second, publishes unpublished rows, and marks a row published only on success; a failed or unreachable-broker attempt just leaves it for the next tick. Verified live: stopped RabbitMQ, created an order (still `201`, order exists, an unpublished outbox row exists, no saga started), restarted RabbitMQ, watched the row get published on the very next tick and the saga run to completion.

- **Transactional Inbox** — the consumer-side counterpart, in payment-service (for `order.created` and `driver.assignment_failed`) and order-service (for `driver.assigned` and `payment.refunded`): every inbound event is claimed in an `inbox_events` / `InboxEvent` table, keyed by the publisher-assigned `eventId`, *before* its business effect runs. Status moves through `RECEIVED → PROCESSING → PROCESSED` / `FAILED` — richer than a bare seen/unseen flag, so a crash mid-handler or a dead-lettered event leaves a real, queryable record rather than vanishing. A redelivery that finds a `PROCESSED` claim is acked as a clean no-op: no double charge, no double refund, no duplicate `order.confirmed`/`order.cancelled` republish. The claim itself commits independently of the business write that follows it, specifically so a failed attempt (rolled back) doesn't erase the evidence that the attempt happened.

- **Delayed retry queue** (payment-service): a *transient* failure (DB connectivity/timeout — not a poison message) is routed to a `payment.retry.30s` TTL queue instead of failing immediately. RabbitMQ dead-letters it back to the main exchange after 30 seconds, using its original routing key, for another attempt — up to 3 times before it's treated as permanent and dead-lettered for real.

- **Dead Letter Queue** (payment-service): a `PoisonMessageError` (malformed payload, schema violation, unknown event type, business validation failure) or an exhausted transient retry is published, with full diagnostics attached (category, reason, delivery attempts, producer, schema version), straight to `payment-service.dlq` — never silently dropped, never retried forever. An in-memory sliding-window burst detector also flags when failures of the same category/producer spike, as an earlier signal than "someone happens to check the DLQ".

### Event Schema Versioning

Every event published in this system carries `producer` and `schemaVersion` fields in its payload (see `publish_event`/`publish` in each service's messaging module) — added during the poison-message work but unused until now. `order.created` is the first event to actually use it:

```
v1  { ..., "totalAmount": "9.99" }                                    schemaVersion: 1  (implicitly USD)
v2  { ..., "amount": { "value": "9.99", "currency": "USD" } }         schemaVersion: 2
```

The change is deliberately not a cosmetic rename — `totalAmount` (a bare string) becomes a structured `amount` object, forcing real normalization logic on the consumer side rather than a find-and-replace. Both consumers of `order.created` (payment-service and notification-service) parse through a small **version-aware parser** — `app/core/event_versioning.py` (Python) and `src/events/order-created.parser.ts` (TypeScript), independent implementations of the same convention, not shared code — that dispatches on `schemaVersion` and produces one normalized shape (`orderId`, `amount`, `currency`) the rest of the handler works with. Nothing downstream of the parser knows or cares which version actually arrived on the wire; a v1 payload gets `currency` defaulted to `USD` (v1 never had a concept of currency — every v1 event was implicitly USD), and `payment-service`'s `transactions.currency` column persists whichever currency actually applied.

- **Dual-version support**: order-service (the producer) only ever emits v2 now, but both consumers still accept v1 for backward compatibility — verified live by publishing a synthetic v1-shaped event directly and confirming it's charged correctly with `currency` defaulted to `USD`.
- **Logging version usage**: every successfully parsed `order.created` logs its `schemaVersion` and `currency`; a v1 event additionally logs a `WARNING`-level deprecation notice (`order.created v1 received ... deprecated, producer should migrate to v2`) in both consumers — the signal to watch before removing v1 support for good.
- **Unsupported versions are poison, not silent failures**: an event with a `schemaVersion` neither parser recognizes raises `SchemaViolationError`, gets dead-lettered with full diagnostics, and leaves a `FAILED` row in `inbox_events` — verified live with a synthetic `schemaVersion: 99` event.
- **Deprecating v1 cleanly**: once the `order.created v1` warning stops appearing in production logs for a full deployment cycle, delete `_parse_v1`/`parseV1` and the `version == 1` entry in each parser's dispatch table — nothing else in either consumer needs to change. Until then, any producer still on v1 keeps working exactly as before.

### Message Contracts

Schema versioning (above) says *which shape* an event claims to be; message contracts say *whether it actually is*. Every event's shape is defined once, as a JSON Schema file in **`/shared/events`** at the repo root — the single source of truth every service validates against, Node and Python alike, instead of each service carrying its own idea of what `order.created` looks like:

```
shared/events/
  order.created.v1.schema.json          order.created.v2.schema.json
  payment.succeeded.v1.schema.json      payment.refunded.v1.schema.json
  driver.assigned.v1.schema.json        driver.assignment_failed.v1.schema.json
  order.confirmed.v1.schema.json        order.cancelled.v1.schema.json
```

```
Build Event → Validate Against Schema → Valid? → YES → Publish
                                              → NO  → Reject, log, never publish
```

- **Producer-side, fail-fast**: every publish path in the system validates the fully-built event (including `eventId`/`producer`/`schemaVersion`) against its schema *before* anything goes out — `messaging.py`'s `publish_event()` (payment-service, driver-matching-service) and `publisher.ts`'s `publish()` (order-service) reject and log an error instead of publishing. `order.created` is the one exception to "validate inside the generic publish helper," since it doesn't go through one at all (see the Outbox pattern above) — it's validated at construction time in `order.service.ts`, before the order-creation request ever reaches Postgres, *and* revalidated defensively in the outbox-publisher right before the actual RabbitMQ publish.
- **Consumer-side, defense-in-depth**: every consumer (payment-service, driver-matching-service, order-service, notification-service) also validates what it receives, independent of whatever the producer already checked — "in case another producer bypasses validation or an older service is still running." payment-service and order-service already classify malformed events as poison (see Reliability above); a contract violation there is simply a new source of `SchemaViolationError`, flowing through the exact same DLQ/inbox-`FAILED` machinery as any other malformed event, no new failure path needed. driver-matching-service and notification-service have no DLQ — a contract violation there is logged and the message dropped, same as an unparseable one already was.
- **Validators**: [ajv](https://ajv.js.org/) (Node, `src/events/schema-validator.ts`) and [jsonschema](https://python-jsonschema.readthedocs.io/) (Python, `app/core/schema_validator.py`) — one small module per service (not shared code, same convention, same underlying schema files), each keeping its own `routingKey -> schemaVersion -> schema file` index for only the events that service actually publishes or consumes. Every schema sets `additionalProperties: false`, so an unexpected extra field is a violation too, not just a missing or mistyped one.
- **Verified live**: publishing each of a missing required field, a wrong type, an invalid currency code, and an unrecognized `schemaVersion` through the real producer functions (both languages) was rejected before RabbitMQ ever saw it — queue depths stayed at zero throughout. Publishing a malformed event directly to RabbitMQ (bypassing producer validation entirely, simulating a non-compliant producer) was still caught consumer-side, dead-lettered, and left a `FAILED` `inbox_events` row. A correctly formed order was then placed through the real API and still flowed through the entire saga to `CONFIRMED`.

### Security Hardening

Four unrelated things bundled under one name: fail fast on bad config, don't trust the network by default, never let a secret leak, and don't run as root. None of these are about any one feature — they're about not being the reason an otherwise-solid system gets popped.

**Configuration validation.** Every service now validates its environment at startup and refuses to boot on anything missing or malformed, rather than limping along with `undefined` until the first request that needs it fails opaquely. Node services (gateway, auth-service, order-service, notification-service) use a `zod` schema in `config/index.ts`; on failure it prints `[service] Invalid environment configuration:` plus one line per bad field and calls `process.exit(1)` — never an uncaught stack trace. Python services already had this partially via `pydantic-settings`' required `database_url: str` field; strengthened with `field_validator`s (connection-string prefix checks) and a formatted `try/except` around `Settings()` so a validation failure prints the same clean one-line-per-field format instead of a raw pydantic traceback. `DATABASE_URL`/`RABBITMQ_URL` are required with no default (a missing DB or broker URL is always a real misconfiguration); `PORT`/`NODE_ENV`/service URLs keep sensible defaults but are format-checked if set. auth-service's Prisma client (and order-service's 3 separate ones) now import this validated `config.databaseUrl` instead of reading `process.env.DATABASE_URL` directly, so the check actually runs before a connection pool gets constructed with a bad string.

**HTTP hardening.**
- **Helmet** (or the hand-rolled equivalent for the 3 FastAPI services, which have no Node-Helmet analog): `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security`. Deliberately no CSP on the Python side — those services' FastAPI `/docs` (Swagger UI) loads its own JS from a CDN, and a strict `default-src 'self'` would break it for no real benefit on a JSON-only API.
- **CORS**: every service went from `cors()`/`allow_origins=["*"]` (reflects any origin — not access control, just a formality) to an explicit `CORS_ALLOWED_ORIGINS` allowlist. The 3 Python services' old config (`allow_origins=["*"]` + `allow_credentials=True`) was actually a known-invalid combination per the CORS spec; Starlette silently reflected the request's Origin back instead, which is "trust everything" with extra steps.
- **Request size limits**: `express.json({ limit: '100kb' })`, explicit rather than relying on body-parser's identical-but-unstated default. The 3 Python services get a new `BodySizeLimitMiddleware` (Content-Length-based — the standard low-effort mitigation; a client using chunked transfer-encoding without Content-Length could still evade it, which is what a reverse-proxy-level cap is for in a real deployment, not something worth hand-rolling per-service ASGI stream accounting for).
- **Validation on every route** was already true before this pass (zod on the Node side, pydantic models on the Python side) — audited, no gaps found.

**Secret handling**, audited rather than changed (nothing was wrong): auth-service's RS256 private key is `.gitignore`d (`keys/`) and confirmed never tracked (`git ls-files | grep -i key` → no hits); every `.env.example` was cross-checked against its service's actual config reads (one gap found and fixed: `LOG_LEVEL` was missing from gateway's `.env.example`); a grep for hardcoded `password=`/`secret=`-shaped strings in application source turned up nothing beyond the already-known, already-documented dev-only defaults in `docker-compose.yml`. The one real gap: the root `.gitignore` was a single line (`logs/`) — every actual secret was already protected by each service's own `.gitignore`, but as defense-in-depth a repo-root catch-all (`.env`, `.env.*`, `*.pem`, `*.key`, with `.env.example` explicitly re-allowed) now guards against a future service that forgets to add its own.

**Container hardening.** Every Dockerfile now runs as a non-root user in its final stage — the 4 Node images use the official `node` image's built-in unprivileged `node` user (nothing to create), the 3 Python images create one explicitly (`python:3.11-slim` ships no equivalent), with `COPY --chown=...` so the app's own files are actually readable by it. A `.dockerignore` was added to all 7 (none existed before) excluding `node_modules`/`.venv`/`.env`/`.git`/logs — and, for auth-service specifically, `keys/`, so the RS256 private key can never end up baked into an image layer even by accident. Base images were left as `node:20-alpine`/`python:3.11-slim` — already reasonably minimal, appropriately-scoped "where practical" without migrating to distroless (no shell, breaks the existing `CMD ["sh", "-c", ...]` pattern and complicates `pnpm`/`pip` for no real gain here).

**Two real bugs found during verification, not before it** — both `errorHandler.ts` (identical across all 4 Node services):
1. CORS running *before* `requestId` in `app.ts` meant a rejected cross-origin request skipped straight to error-handling middleware without `requestId` ever setting `req.log` — so `errorHandler`'s own `req.log.error(...)` call crashed, and Express's default error path leaked a full stack trace with real file paths back to the client. Fixed by moving `requestId` before `cors()` in all 4 services — request identification is now the outermost concern, so *every* request gets logged, rejected or not.
2. `errorHandler` only recognized its own `AppError` subclasses — any other library error (e.g. `body-parser`'s `PayloadTooLargeError`, which already carries the correct `413`) fell through to a generic `500`, discarding a status the library had already gotten right. Fixed by trusting `http-errors`' own `expose: true` flag (what body-parser's errors are built on) as the signal that a non-`AppError`'s status/message is safe to hand back — not just any object with a `statusCode`-shaped property, which could be true by accident for something that was never vetted as client-safe.

**Also found, explicitly not fixed (pre-existing, unrelated to this pass):** payment-service's Docker image crashes on startup — `schema_validator.py` computes the shared JSON Schema directory via `Path(__file__).resolve().parents[4]`, an assumption about the full monorepo's directory depth that breaks once only the single service directory is copied into the build context. And auth-service's Docker build fails outright at `tsc` — `user.repository.ts` uses the named-import form of `PrismaClient` that this same codebase's own comments elsewhere (`order.repository.ts`) document as broken under Node 20/real-ESM, a fix order-service already has and auth-service never got. Both predate this session's changes and are containerization/packaging bugs, not security ones — flagged here rather than silently worked around.

**Verified live** (all against the real running services, not simulated):
- Unset/malformed `DATABASE_URL` and `RABBITMQ_URL` on order-service and payment-service: both exited with code `1` and the exact bad field named, in both languages' formatted-error style.
- Sent a request with `Origin: http://evil.com` to all 4 Node services and restaurant-service: Node returned a clean `403 {"error":"ForbiddenError","message":"Not allowed by CORS"}`; a CORS preflight `OPTIONS` against restaurant-service returned `400` with no `Access-Control-Allow-Origin` header. The same request with the allowed origin succeeded on all 5 with the correct `Access-Control-Allow-Origin` echoed back.
- Sent a 200KB JSON body to `POST /auth/signup`, `POST /orders`, `POST /notifications` (Node, limit 100kb) and `PATCH /restaurants/{id}` (Python, limit 100kb): all four correctly returned `413`.
- Grepped every log line from repeated signup/login attempts for the literal test password: zero matches.
- Built all 7 Docker images (auth-service's pre-existing build failure aside) and ran each with `--entrypoint whoami`: `node` for the 4 Node services, `appuser` for the 3 Python services — none root.

---

## Service Architecture

### Node.js / Express / TypeScript Services
(`gateway`, `auth-service`, `order-service`, `notification-service`)

```
{service}/
├── src/
│   ├── routes/         # Route definitions only — no logic
│   ├── controllers/    # Req/res handling, delegates to services
│   ├── services/       # Business logic
│   ├── models/         # DB models (Prisma / raw pg)
│   ├── clients/         # Outbound HTTP clients to other services (retry + circuit breaker live here)
│   ├── events/          # RabbitMQ publisher/consumer, where applicable
│   ├── middleware/      # Auth checks, request-id, error handling, validation
│   ├── config/          # Env loading, DB connection, logger
│   └── app.ts           # Express app setup, middleware mounting
├── server.ts            # Entrypoint — starts the app, kicks off messaging (non-blocking)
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
│   ├── api/             # APIRouters (thin endpoint handlers)
│   ├── core/            # Settings, request-id middleware, JSON logging, retry/cache/messaging helpers
│   ├── models/           # SQLAlchemy models
│   ├── schemas/          # Pydantic request/response schemas
│   ├── services/         # Business logic
│   ├── events/            # aio-pika consumer, where applicable
│   ├── db/               # Session / engine setup
│   └── main.py           # FastAPI() instance, lifespan (starts messaging in the background), router includes
├── Dockerfile
├── .env.example
├── .gitignore
├── requirements.txt
└── pyproject.toml
```

**Dev runner:** `uvicorn app.main:app --reload --port <PORT>`

---

## Workers: API / Worker Process Separation

Before this phase, `order-service` (say) was one process doing three unrelated jobs: serving HTTP, consuming RabbitMQ events, and — via the outbox pattern — publishing them. That's fine until traffic on one of those jobs spikes: 10,000 RabbitMQ events/min makes the process CPU-bound, and suddenly HTTP responses slow down too, even though the API itself was never the bottleneck. Two workloads sharing one process means you can't scale, restart, or reason about them independently.

The fix is the industry-standard one: split each service into an **API** process (HTTP only — request validation, authentication, business commands, immediate responses) and a **worker** process (every piece of async work — RabbitMQ consumers, and for order-service, the outbox publisher too). Same codebase, same Docker image, a different entry point and command:

```
Before                              After

order-service                       order-api              order-worker
├── HTTP API                        └── HTTP only           ├── Outbox Publisher
├── RabbitMQ Consumer                                        └── RabbitMQ Consumer
└── Outbox Publisher
```

order-service already had a head start here — the outbox publisher ran as its own process (`outbox-publisher.ts`) since the Outbox pattern's own phase. This is that idea taken one step further: the saga consumer (and the `order.confirmed`/`order.cancelled` publishing it triggers) moves out of the API too, and the two async pieces are consolidated into one `worker.ts` entry point rather than staying as separate processes — matching the "one clear responsibility" framing this phase is about, without multiplying the number of moving parts further than necessary.

**What moved out of each API, concretely:**
- **order-api**: no RabbitMQ connection of any kind. `POST /orders` writes the order row and its outbox row in one Postgres transaction, same as before the split — publishing that row is entirely `order-worker`'s job.
- **payment-api** / **driver-api**: pure Postgres CRUD. Charging, refunding, and driver assignment are saga-consumer-triggered, and that consumer is now worker-only — confirmed by grepping both services' HTTP routes for a direct `publish_event`/`messaging.` call before making this change: there wasn't one.
- **notification-api**: keeps its one real HTTP route (`POST /notifications`, direct/manual sends) but no longer touches RabbitMQ — the order-lifecycle consumer is worker-only.

**Metrics and tracing are genuinely separate per process**, not just conceptually — each worker gets its own `MeterProvider`/`TracerProvider` with a distinct `service.name` (`order-service-worker`, `payment-service-worker`, `driver-matching-service-worker`, `notification-service-worker`), so Jaeger and the Grafana dashboards show them as their own nodes rather than merging worker spans into the API's. Business metrics split naturally along the same line: API processes report `http_requests_total`/`http_request_duration_seconds` (Dashboard 2 — Service Health); workers report `events_consumed_total`, `retry_count_total`, `dlq_count_total`, `outbox_backlog`, `outbox_publish_*_total` (Dashboard 3 — Messaging) — no new dashboard queries needed, the `exported_job` label just got more precise.

One real bug caught making this change: `notification.service.ts`'s `dispatchNotification()` is called from *both* the API's controller (direct `POST /notifications`) and the worker's consumer — a genuinely shared module across two now-separate processes, the same class of hazard the Outbox phase's `schema-validator.ts` already had a fix for (`metrics.getMeter()` called directly against `@opentelemetry/api`, deferring to whichever provider is registered in the calling process, instead of importing one process's pre-bound `meter` singleton and silently mislabeling the other's metrics). Applied the identical fix here before it ever shipped.

**Workers have no business HTTP surface at all** — just `/health/live`, `/health/ready`, `/health/startup`, served by a bare-bones Express/FastAPI app with no helmet, CORS, or rate-limiting (nothing there is reachable from a browser or worth hardening against). Readiness reflects what each worker actually depends on:
- `order-worker`: Postgres, **two independent RabbitMQ connections** (the saga consumer/publisher and the outbox publisher each connect separately), and an `outbox_loop` check distinct from "is RabbitMQ connected" — it tracks the poll loop's own last-tick timestamp, catching a stuck `setInterval` callback that a pure connection-state check would miss entirely.
- `payment-worker` / `driver-worker` / `notification-worker`: Postgres (where applicable) + RabbitMQ.

payment-service's `/internal/poison-metrics` diagnostics endpoint moved from the API to the worker for the same reason: it reads an in-process sliding window (`app/core/poison_metrics.py`) that only the process actually consuming and classifying events ever populates — left on the API, it would just report empty forever.

**Docker Compose**: each pair shares one `build:`, differing only in `command:` — e.g. `order-api` runs `["node", "dist/server.js"]`, `order-worker` runs `["node", "dist/worker.js"]`. Workers get no `container_name` and no published host port (both would break `docker compose up -d --scale payment-worker=3` — container names must be unique, and multiple replicas can't all bind the same host port); their healthcheck runs against the container's own internal `localhost` regardless.

**A real, pre-existing bug this phase had to fix to even verify itself**: none of the 4 saga-participant services' Docker images actually worked before this change. Each one's `schema_validator` resolves `/shared/events` (the JSON Schema contracts every service validates against) via a hardcoded `parents[4]`-style climb from its own file — correct in local dev, where the full monorepo checkout is on disk, but a Docker build only ever copies the one service's directory, so the same climb runs out of parent directories and throws (`IndexError` in Python, silently wrong path in Node) the instant anything tried to publish or consume an event inside a container. Verified live: `payment-worker` crashed on startup with exactly this before the fix. Fixed by making every `schema_validator` resolve via an overridable `SCHEMA_DIR` environment variable, changing the 4 affected services' Docker build context to the repo root (needed so their Dockerfiles can `COPY shared/events` into the image at all), and setting `SCHEMA_DIR=/app/shared/events` in each Dockerfile. This was a blocking prerequisite for this phase's own verification (worker scaling, worker down/up), not scope creep — every one of the 4 services' worker containers would otherwise have crashed on first message.

**Verified live**, all against real infrastructure — Postgres/RabbitMQ/RabbitMQ management API, real Docker containers, no simulation:
- **Worker down, API unaffected**: killed `order-worker` outright, then placed 5 real orders through the gateway — all returned `201`, and `order-api`'s `/health/ready` stayed fully `UP` (it has no RabbitMQ dependency to lose). Confirmed via direct Postgres query: all 5 orders and their outbox rows were written (`OutboxEvent` unpublished count: 5) — nothing lost, just queued.
- **Worker restarted, backlog drains automatically**: restarted `order-worker` — the outbox backlog drained to `0` within seconds with no manual intervention, and all 5 previously-stuck orders reached a terminal state (`CONFIRMED`/`CANCELLED`), completing the saga they'd been waiting on.
- **Scaled `payment-worker` to 3 replicas** (`docker compose up -d --scale payment-worker=3`): confirmed 3 distinct consumer connections on `payment-service.saga-events` via `rabbitmqctl list_consumers`. Placed 6 real orders — RabbitMQ's competing-consumers distribution split them evenly, 2 per replica, confirmed via each container's own logs. Then published the *same* `eventId` 5 times directly to the exchange while all 3 replicas were live and competing for it: exactly **one** transaction was created (confirmed via Postgres), with the other 4 deliveries — landing across all 3 replicas, including the same replica that processed it first — each independently recognizing it as already-claimed via the Inbox pattern and skipping the charge. Scaled back to 1 replica afterward.
- **Load isolation, both directions**: flooded RabbitMQ with 150 synthetic events for `order-worker` to process while hammering `order-api`'s `GET /orders/:id` — API latency stayed flat (~3-4ms, identical to its unloaded baseline) throughout, since the API process doesn't hold a RabbitMQ connection to contend with at all anymore. Conversely, fired 200 concurrent HTTP requests at `order-api` (completed in under a second) immediately followed by 3 real orders — all reached a terminal state within 1-2 seconds, confirming the preceding HTTP burst never touched the worker's own throughput.

---

## Health Endpoints

A single `GET /health` answers one question badly: "is the process alive" and "can it actually do its job right now" get conflated into one status, which is exactly backwards for how a container orchestrator needs to treat them — restarting a process that's alive but can't reach its database doesn't fix anything, and pulling a process out of the load balancer just because it's mid-boot is premature. Every service now exposes three separate endpoints instead, each answering a different question:

| Endpoint | Question | Checks dependencies? | On failure |
|---|---|---|---|
| `GET /health/live` | Is the process alive and able to handle HTTP? | No — never fails once the server is listening | Never returns non-200 |
| `GET /health/startup` | Has the service finished its one-time boot sequence? | No | `503` while still starting, `200` once done |
| `GET /health/ready` | Can this instance actually serve traffic right now? | Yes | `503` if any critical dependency is down |

`/health/live` and `/health/startup` always return `200` once the HTTP server is up (`start.sh` and Docker's own `HEALTHCHECK` directives poll `/health/live` for exactly this reason — a dependency blip shouldn't make an orchestrator kill and restart a perfectly healthy process). `/health/ready` is the only one that reflects the outside world, and returns a detailed per-dependency report, e.g.:

```json
{
  "status": "DOWN",
  "service": "payment-service",
  "timestamp": "2026-07-27T12:03:58.719Z",
  "checks": {
    "postgres": { "status": "DOWN", "critical": true, "error": "connection refused" },
    "rabbitmq": { "status": "UP", "critical": true }
  }
}
```

Each check carries a `critical` flag rather than every dependency automatically gating readiness — overall `status` only flips to `DOWN` (and the HTTP status to `503`) if a *critical* check fails:

| Service | Checks | Notes |
|---|---|---|
| gateway | — | Pure HTTP proxy, owns no dependency of its own. `/health/ready` always `200` with an empty `checks` map — each proxied service exposes its own readiness independently, and folding their state into the gateway's would conflate "can the gateway serve traffic" with "is the whole system healthy." |
| auth-service | postgres (critical) | |
| restaurant-service | postgres (critical), redis (**non-critical**) | `app/core/cache.py`'s cache-aside helpers already fail open on a Redis outage and fall back to Postgres — readiness would be lying if a cache miss took this instance out of the load balancer. |
| order-service | postgres (critical), rabbitmq (critical) | RabbitMQ is critical here even though the Outbox pattern means order *creation* itself survives a broker outage (rows just queue up in `outbox_events`) — "not ready" is still the right response to "I can't publish or consume saga events right now." |
| driver-matching-service | postgres (critical), rabbitmq (critical) | |
| payment-service | postgres (critical), rabbitmq (critical) | |
| notification-service | rabbitmq (critical) | No database — a pure consumer/dispatcher. |

**Postgres** is checked with a real `SELECT 1` against the same connection pool each service already uses for its normal queries (Prisma's `$queryRaw` for the Node/Prisma services, SQLAlchemy's `engine.connect()` for the Python services) — not a second, separate connection just for health checks.

**RabbitMQ** turned out to be more subtle than a boolean flag. The two amqplib-based services (order-service, notification-service) track connection state via `'connect'`/`'disconnect'` event handlers, which fire promptly. The two aio_pika-based services (driver-matching-service, payment-service) originally read `_connection.is_closed` — this looked reasonable but **verified live that it's wrong**: aio_pika's `RobustConnection` deliberately hides reconnection from callers (that's the entire point of "robust" — publish/consume code shouldn't have to care about transient reconnects), so `is_closed` stayed `False` for over 90 seconds straight after RabbitMQ was actually stopped. Fixed by making the check active instead — open a throwaway channel and close it, timing out after 2 seconds — which correctly flipped to `DOWN` within a few seconds of the outage and recovered correctly once RabbitMQ came back. Also dropped both services' AMQP heartbeat from the 60-second default to 5 seconds, since the underlying connection still needs *some* mechanism to eventually notice a dead socket even with an active probe layered on top.

**Verified live**, with real infrastructure stopped and started, not simulated:
- Stopped Postgres: `/health/live` stayed `200` on every affected service; `/health/ready` flipped to `503` on all 5 Postgres-owning services within one request, each reporting `postgres: DOWN` with the real driver error; restaurant-service's `redis: UP` stayed unaffected since it's non-critical; gateway and notification-service (no Postgres dependency) were untouched. Restarted Postgres — every service's readiness recovered to `200` automatically, no restart needed.
- Stopped RabbitMQ: all 4 dependent services (order, driver-matching, payment, notification) flipped to `503` within 3 seconds. Restarted RabbitMQ — the two aio_pika services recovered within a few seconds (5s `reconnect_interval`), the two amqplib services within about 20 seconds (exponential backoff) — all four self-healed with no manual intervention.
- Confirmed via Prometheus/Grafana (Dashboard 5 — Infrastructure, from the Grafana phase): stopping Postgres and RabbitMQ together dropped `pg_up` to `0` and flipped the `rabbitmq` scrape target to `down` within one scrape interval, and both the PostgreSQL Connections and RabbitMQ Connections panels went empty — the same outage, visible from the infrastructure layer independently of any one service's own `/health/ready` response. Both recovered to reporting real data again once the containers came back.

---

## Graceful Shutdown

Before this phase, stopping a service meant `SIGTERM` → the process dies immediately, mid-request, mid-message, telemetry still sitting unflushed in a batch buffer. Every in-flight HTTP response gets cut off, every RabbitMQ message being processed is abandoned unacked (safe under at-least-once delivery, but forces a redundant redelivery-and-reprocess on whatever replaces it), and up to one full export interval's worth of traces/metrics is silently lost. Fine for a crash; not how a deploy or a scale-down should behave.

Every process now runs the same shutdown sequence on `SIGTERM`/`SIGINT`:

```
signal received
     │
     ▼
readiness flips to DOWN          (load balancer stops routing here)
     │
     ▼
stop accepting new work           (HTTP: stop listening · workers: cancel consumers, stop timers)
     │
     ▼
let in-flight work finish         (current request completes · current message acks/nacks)
     │
     ▼
close connections/pools           (DB, Redis, RabbitMQ)
     │
     ▼
flush OpenTelemetry                (force-export whatever hasn't hit the 5s batch timer yet)
     │
     ▼
exit
```

**APIs** (Node/Express, Python/FastAPI): mark readiness `DOWN` first, then stop accepting new HTTP connections while letting whatever's in flight complete, then close DB/Redis pools, flush tracing/metrics, exit.

**Workers**: cancel their RabbitMQ consumer(s) — `channel.cancel()` (amqplib) / `queue.cancel()` (aio_pika) stops new deliveries without disrupting a handler already in flight — wait (bounded, 5s) for any in-flight handler to finish so it can still ack/nack correctly, stop any background loop (order-worker's outbox publisher runs on a `setInterval`, not a consumer, so this means `clearInterval` plus draining whatever `pollOnce()` call was already running), then close RabbitMQ connections, DB pools, and flush telemetry.

**Node specifics**: every API server now captures the `http.Server` instance from `app.listen()` (previously discarded) so `.close()` can be called on it, paired with `.closeIdleConnections()` (Node 18.2+) called immediately alongside it — without that second call, an idle keep-alive connection sitting between requests holds `.close()`'s callback pending until Node's default `keepAliveTimeout` (~5s) elapses on its own, since `.close()` alone only refuses *new* connections and waits for existing ones to end naturally, it doesn't proactively close idle ones. Each of the 4 services' `tracing.ts`/`metrics.ts` (and every worker's `-worker` counterpart) now exports its `TracerProvider`/`MeterProvider` instance directly — previously only the derived `Tracer`/`Meter` were exported — so shutdown code can call `.shutdown()` on the provider itself, which is what actually forces the `BatchSpanProcessor`/`PeriodicExportingMetricReader` to flush their buffers instead of dropping whatever hadn't hit the next scheduled export.

**Python/uvicorn specifics**: uvicorn installs its own `SIGTERM`/`SIGINT` handlers (via `asyncio.loop.add_signal_handler()`) to drive its native graceful HTTP shutdown — stop accepting connections, drain in-flight requests. Application code installing a second handler for the same signal would silently *replace* uvicorn's instead of running alongside it (only one handler per signal per event loop), breaking uvicorn's own draining. So none of the 4 Python services touch the raw OS signal at all — every bit of custom cleanup (DB engine `dispose()`, OTel provider `shutdown()`, RabbitMQ consumer cancellation for workers) lives in the FastAPI **lifespan's post-`yield` block** instead, with the readiness flag flipped as the very first statement there. The ASGI lifespan-shutdown event fires essentially concurrently with uvicorn already refusing new connections, so this satisfies "fail readiness immediately" in practice.

**order-worker is the most involved single process** in this phase: it owns three independent RabbitMQ connections (the saga consumer, the saga-event publisher, and the outbox publisher's own connection) and two independent Prisma clients (`outbox.repository.ts`, `inbox.repository.ts` — the latter's client wasn't even exported before this phase), all needing their own graceful teardown, consolidated into one ordered sequence in `worker.ts`.

**payment-worker uniquely runs two independently-active consumers** in one process — the `payment-service.saga-events` queue and the `payment-service.dlq` queue — each gets its own consumer tag and in-flight counter so shutdown can cancel and drain both without either blocking on the other. The third queue, `payment-service.retry.30s`, needs no cancellation at all: it's a pure TTL/dead-letter-exchange mechanism (messages sit until their delay expires, then get auto-redelivered), never actively consumed by application code.

Every process's own shutdown sequence is bounded by a force-exit safety timeout (8s) comfortably under Docker's default `SIGTERM`→`SIGKILL` grace window (10s), so a hung shutdown still exits cleanly via `process.exit(1)`/equivalent rather than being SIGKILLed mid-cleanup — and `docker-compose.yml` additionally sets an explicit `stop_grace_period: 30s` on every app service, for the legitimate case of draining an actually-long-running request or a slow in-flight message.

**Verified live**, all three of the scenarios this phase set out to prove, against real infrastructure — no simulation:

- **In-flight HTTP request survives shutdown**: opened a raw TCP connection to `order-api`, sent a request with headers deliberately incomplete (holding the connection open, in-flight from the server's perspective), sent `SIGTERM` to the process, then confirmed two things before finishing the request — a *new* connection attempt during the shutdown window was immediately refused (`ECONNREFUSED`, since the server had already stopped listening), while the original in-flight connection, completed a second later, still received a real `200 OK`. The process then exited cleanly. Log confirms the full sequence: `SIGTERM received` → the in-flight request's own `request handled` log line → `graceful shutdown complete`.
- **In-flight RabbitMQ message finishes and acks, no duplicate processing**: published 8 real `order.created` events to the saga exchange, split across an isolated `payment-worker` instance and the already-running one (RabbitMQ's normal competing-consumers dispatch), then sent `SIGTERM` to the isolated instance immediately after publishing. Its log shows 4 messages received *before* shutdown began, then fully processed (transaction created, `payment.succeeded` published) *after* — proving the in-flight drain actually waited for real async work (a DB write + a publish) to complete rather than just returning instantly. Verified via direct Postgres query: all 8 orders (4 processed by the shutting-down instance, 4 by the other) produced **exactly one** transaction row each — zero duplicates — and `rabbitmqctl list_queues` confirmed both `payment-service.saga-events` and `payment-service.dlq` ended at 0 messages / 1 consumer, meaning the shutting-down instance's consumer was cleanly cancelled with nothing left stuck unacked.
- **Telemetry isn't lost on shutdown**: triggered a real cross-service saga cascade (an `order.created` → `payment.succeeded` → driver-matching's assignment failure → `driver.assignment_failed` back to payment-service) timed so the final `driver.assignment_failed` handling — and the `refunds_total`/`events_consumed_total` metrics it recorded — landed on an isolated `payment-worker` instance *during* its own `SIGTERM`-triggered shutdown, well inside the 5-second metrics export interval that would otherwise have dropped it. Confirmed the `process driver.assignment_failed` span reached Jaeger (queried its HTTP API directly, matched by `event.id`), and confirmed the metric reached both the OTel Collector's `/metrics` endpoint and, from there, got scraped into Prometheus itself (`refunds_total{exported_instance="..."} 1`, queried via Prometheus's own HTTP API) — a data point that could only have arrived via the forced `meterProvider.shutdown()` flush, since the process exited well under a second after recording it.

---

## Frontend

Every prior phase was verifiable with `curl` and log lines — useful for proving correctness, useless for actually *seeing* the system work. `frontend/` is a small React/TypeScript/Vite single-page app that gives the whole saga a face: browse restaurants, add items to a cart, place a real order, then watch it move through the exact saga this README describes — payment, driver assignment, delivery — as it actually happens, not a mockup of it.

**Stack**: React 19 + TypeScript, Vite, React Router, TanStack Query (polling, caching, retry), Axios, Tailwind CSS v4. No state-management library beyond two small `Context`s (`AuthContext` for the JWT/user, `CartContext` for the in-progress cart) — there's no server state complex enough here to need one, and TanStack Query already owns the actual API data.

**Talks only to the gateway** (`http://localhost:3000` by default, `VITE_API_BASE_URL`) — never a service directly. The gateway is a pure reverse proxy (see [Service Architecture](#service-architecture)), so the frontend's API client (`src/lib/api.ts`) is a thin typed wrapper: signup/login against `/auth`, browsing against `/restaurants`, order placement and polling against `/orders`, and two read-only polls — `/payments/:orderId` and `/assignments/:orderId` — for the two saga-internal services that have no auth of their own and happily answer "has this order been paid/assigned yet" to anyone who asks.

**Pages**: restaurant list → restaurant menu (add to cart) → cart → checkout (`POST /orders`) → order detail. Login/signup are separate routes; `/orders` and `/orders/:id` are behind a `ProtectedRoute` that redirects to `/login` (round-tripping back via router state) if there's no token in `localStorage`.

**The order detail page is the actual point of this phase**: a live pipeline — Order placed → Payment → Driver assigned → Preparing → Out for delivery — built from three independently-polled queries (`GET /orders/:id`, `GET /payments/:orderId`, `GET /assignments/:orderId`) that TanStack Query refetches every 2 seconds until the order reaches a terminal status (`DELIVERED`/`CANCELLED`), then stops. A 404 from the payment/assignment endpoints isn't treated as an error — it means "the saga consumer hasn't gotten to this order yet," which the pipeline renders as a pending/active step rather than a failure. If driver-matching-service ever can't find an available driver, the real compensating-refund path (`payment.refunded` → order `CANCELLED`) renders as a distinct cancelled state with an explanation, not a generic error banner. Since nothing in this project has a restaurant/driver-facing app yet to advance an order past `CONFIRMED`, the page also exposes a manual "mark as preparing / out for delivery / delivered" button wired straight to `PATCH /orders/:id/status` — the same endpoint order-service already exposes with (deliberately, per its own `TODO(phase 2)`) no role restriction yet — so the full lifecycle is something you can actually click through end to end.

**Verified live**, the whole flow against the real running stack, not a mock: signed up a new user through `/auth/signup`, confirmed the response matches the frontend's `AuthResponse` type field-for-field; placed a real order through `/orders` and confirmed the `Order`/`OrderItem` shapes (`nameSnapshot`/`priceSnapshot`, not renamed) match exactly; polled a real order through to both terminal outcomes — one cancelled (no driver available, payment refunded, exactly as the pipeline's cancelled-state copy describes) and one confirmed with a real driver assignment — then drove the second one through `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` via the manual-advance buttons' underlying endpoint. Every response shape the frontend's TypeScript types assume was checked against a live response body, not just against the OpenAPI-adjacent schemas in each service's source.

---

## Getting Started

### Prerequisites
- Node.js 20+ and pnpm 8+
- Python 3.11+
- Docker Desktop

### One-command local dev (recommended)

From the repo root:

```bash
./start.sh
```

This does the whole sequence for you: starts Postgres/Redis/RabbitMQ/Jaeger/the OTel Collector/Prometheus via Docker Compose and waits for each to be ready, verifies all 5 per-service databases exist, generates auth-service's RS256 keypair if missing, pushes/generates the Prisma clients, runs Alembic migrations for the Python services, then starts every backend service (auth-service first, since everything else fetches its public key at boot) followed by the gateway and finally the frontend, with logs going to `logs/<service>.log`. `Ctrl+C` stops everything cleanly.

Frontend ends up at `http://localhost:5173` — start there. Gateway is `http://localhost:3000`; RabbitMQ's management UI at `http://localhost:15672` (`guest`/`guest`); Jaeger's trace UI at `http://localhost:16686`; Prometheus at `http://localhost:9090`; Grafana at `http://localhost:3100` (anonymous viewer access — no login needed, `admin`/`admin` for the admin account).

### Running a single service manually

**Node.js service** (`gateway`, `auth-service`, `order-service`, `notification-service`):
```bash
cd services/auth-service   # or order-service / notification-service, or gateway/
pnpm install
cp .env.example .env
pnpm run dev      # API
pnpm run worker   # worker — order-service and notification-service only (gateway/auth-service have none)
```

**Python service** (`restaurant-service`, `driver-matching-service`, `payment-service`):
```bash
cd services/restaurant-service   # or driver-matching-service / payment-service
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 3004          # API
uvicorn app.worker_main:app --reload --port 3014   # worker — driver-matching-service/payment-service only (restaurant-service has none); ports shown are driver-matching-service's, see the Services table for each service's actual API/worker port pair
```

**Frontend**:
```bash
cd frontend
pnpm install
cp .env.example .env
pnpm run dev   # http://localhost:5173, expects the gateway at http://localhost:3000
```

### Infrastructure only

```bash
docker compose up -d postgres redis rabbitmq
```

### Full container build

```bash
docker compose up --build
```
(Remember the `auth-service` gap noted above — it isn't in the compose file yet, so run it locally alongside this.)

Scale a worker independently of its API — see [Workers](#workers-api--worker-process-separation):
```bash
docker compose up -d --scale payment-worker=3 payment-worker
```

---

## Project Structure

```
fetch/
├── services/
│   ├── auth-service/            # Node/TS — :3001
│   ├── restaurant-service/      # Python/FastAPI — :3002 (Redis cache-aside)
│   ├── order-service/           # Node/TS — API :3003 (retries, circuit breaker), worker :3013 (saga publisher+consumer, outbox publisher — see server.ts vs worker.ts)
│   ├── driver-matching-service/ # Python/FastAPI — API :3004, worker :3014 (saga consumer+publisher — see app/main.py vs app/worker_main.py)
│   ├── payment-service/         # Python/FastAPI — API :3005, worker :3015 (saga consumer+publisher)
│   └── notification-service/    # Node/TS — API :3006, worker :3016 (saga consumer)
├── gateway/                     # API Gateway — :3000
├── frontend/                    # React/TS/Vite SPA — :5173, talks only to the gateway
├── shared/
│   └── events/                  # JSON Schema message contracts — single source of truth
│                                 # for every event's shape, validated by both Node (ajv)
│                                 # and Python (jsonschema) services
├── infra/
│   ├── postgres/
│   │   └── init.sql             # Per-service DB and user setup
│   ├── otel/
│   │   └── otel-collector-config.yaml  # OTLP receiver -> Jaeger (traces) + Prometheus (metrics)
│   └── prometheus/
│       └── prometheus.yml       # Scrapes the Collector's Prometheus exporter endpoint
├── .github/
│   └── workflows/               # Per-service CI (path-filtered)
├── docker-compose.yml           # Postgres, Redis, RabbitMQ, and every app service except auth-service — order/driver/payment/notification each as an API + worker pair
├── start.sh                     # One-command local dev bootstrap (see Getting Started)
└── README.md
```
