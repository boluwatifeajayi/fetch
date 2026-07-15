# Notification Service

A notification microservice built using Node.js, Express, and TypeScript.

## Ports
- Local Execution: `3006`
- Docker Container: `3006`

## Setup & Running Local

1. Install dependencies:
   ```bash
   pnpm install
   ```

2. Copy `.env.example` to `.env` and update configuration if needed:
   ```bash
   cp .env.example .env
   ```

3. Run in development mode:
   ```bash
   pnpm run dev
   ```

4. Build for production:
   ```bash
   pnpm run build
   ```

5. Start production build:
   ```bash
   pnpm run start
   ```

## No database

This service is intentionally stateless — no Postgres, no `DATABASE_URL`.
Notifications are fire-and-forget for now: `POST /notifications` simulates
sending and returns immediately. No persistence, no delivery tracking, no
retry-on-failure. Revisit with a `notifications` table (and a real
queue/worker instead of synchronous HTTP) once delivery guarantees matter.

Each channel is a separate stub function in `src/services/notification.service.ts`
(`sendPush`, `sendEmail`, `sendSms`), so swapping in a real provider (SNS,
SES, Twilio, etc.) for one channel is a one-function change — the
controller/routes never change.

No auth on this endpoint — same reasoning as driver-matching-service and
payment-service: nothing in the spec called for it, and this looks like a
service-to-service call (e.g. from order-service on a status change), not
a user-facing one.

## Endpoints
- **Health Check**: `GET /health`
- **Send Notification**: `POST /notifications` — `{ userId, type, channel, payload }`, where `channel` is `"push" | "email" | "sms"` → `202 Accepted`
