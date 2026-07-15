# Gateway

API Gateway for the Fetch platform. Node.js / Express / TypeScript.

The frontend only ever talks to `localhost:3000`. Every other service is
internal — the gateway forwards each request to the service that owns it
and forwards the response back untouched.

The gateway owns **no business logic**. `controllers/` and `services/`
exist only for cross-cutting concerns like `/health` — the actual routing
logic lives entirely in `routes/proxy.routes.ts`.

## Structure

```
gateway/
├── src/
│   ├── routes/         # /health route + the proxy table (proxy.routes.ts)
│   ├── controllers/    # Req/res handling for non-proxied routes (/health)
│   ├── services/       # Business logic for non-proxied routes (/health)
│   ├── middleware/      # request-id, error handler
│   ├── config/         # Env loading — downstream service URLs
│   ├── errors/         # AppError subclasses
│   └── app.ts          # Express app setup, middleware mounting
├── server.ts           # Entrypoint — just starts the app
├── Dockerfile
├── .env.example
├── .gitignore
└── package.json
```

## Run locally

```bash
pnpm install
cp .env.example .env
pnpm run dev
```

Server starts on the port set in `.env` (default `3000`).

## Routes

| Path             | Forwards to               | Env var                    |
|------------------|----------------------------|-----------------------------|
| `/health`        | (handled by the gateway)   | —                            |
| `/auth`          | `auth-service` (`:3001`)   | `AUTH_SERVICE_URL`           |
| `/restaurants`   | `restaurant-service` (`:3002`) | `RESTAURANT_SERVICE_URL` |
| `/orders`        | `order-service` (`:3003`)  | `ORDER_SERVICE_URL`          |
| `/drivers`       | `driver-matching-service` (`:3004`) | `DRIVER_SERVICE_URL` |
| `/payments`      | `payment-service` (`:3005`)| `PAYMENT_SERVICE_URL`        |
| `/notifications` | `notification-service` (`:3006`) | `NOTIFICATION_SERVICE_URL` |

Path prefixes are preserved: `POST localhost:3000/auth/signup` is forwarded
as-is to `POST <AUTH_SERVICE_URL>/auth/signup`.

In Docker, these env vars point at the service's container name (e.g.
`http://auth-service:3001`) instead of `localhost` — see the root
`docker-compose.yml`. The code never changes between environments, only
the URLs do.

## Cross-cutting behavior

- **Security headers** — `helmet()`.
- **CORS** — `cors()`, so the frontend can call the gateway from a browser.
- **Request tracing** — every request gets an `X-Request-ID` header
  (reused if the caller already set one), forwarded to whichever service
  handles it, so one request can be traced across multiple services.
- **Logging** — `morgan('dev')` logs every request/response on the gateway
  itself; each proxy additionally logs `METHOD path -> service status Nms`.
- **Downstream failures** — if a service is unreachable (e.g.
  `ECONNREFUSED`), the gateway responds `503 Service Unavailable` with a
  small JSON body instead of leaking a raw Node stack trace.

## Health check

```bash
curl http://localhost:3000/health
```

## Testing the proxies

Start a downstream service (e.g. `notification-service` on `:3006`), then
hit it through the gateway instead of directly:

```bash
curl -X POST http://localhost:3000/notifications \
  -H "Content-Type: application/json" \
  -d '{"userId":"u1","type":"order.created","channel":"push","payload":{}}'
```

If the service isn't running, the same request returns `503` instead of
hanging or crashing the gateway.
