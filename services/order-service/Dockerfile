# Build context is the repo root (see docker-compose.yml), not this
# directory — needed so shared/events (copied into the runner stage
# below) is reachable at all.
FROM node:20-alpine AS base

# Install pnpm
RUN npm install -g pnpm

WORKDIR /app

# Copy lockfile and package config
COPY services/order-service/package.json services/order-service/pnpm-lock.yaml* ./

# Install dependencies
RUN pnpm install

# Copy code
COPY services/order-service/. .

# Generate the Prisma client. Must happen after COPY (needs prisma/schema.prisma)
# and before the build (generated types are imported by TS source).
RUN pnpm exec prisma generate

# Build code
RUN pnpm run build

# Deliberately NOT running `pnpm prune --prod` here: pnpm doesn't track
# `prisma generate`'s output as part of the @prisma/client package's known
# content, so prune deletes it — the container then crashes at startup
# with "Cannot find module '.prisma/client/default'". Keeping devDependencies
# in the image is the simple, reliable tradeoff for now; revisit with a
# proper prod-only reinstall + explicit copy of the generated client if
# image size becomes a real constraint.

# Production stage
FROM node:20-alpine AS runner
WORKDIR /app

# The official node image ships an unprivileged `node` user (uid 1000)
# out of the box — no need to create one. --chown on each copy so the
# final files are actually readable/writable by it, not just root.
COPY --from=base --chown=node:node /app/package.json ./
COPY --from=base --chown=node:node /app/node_modules ./node_modules
COPY --from=base --chown=node:node /app/dist ./dist
# Message contracts (see src/events/schema-validator.ts) — SCHEMA_DIR
# below points schema-validator.ts at this copy instead of its default
# parents[]-climbing resolution, which assumes the full monorepo
# checkout and breaks in a single-service image (verified live against
# payment-service's identical-in-spirit Python module).
COPY --chown=node:node shared/events ./shared/events

EXPOSE 3003
ENV PORT=3003
ENV NODE_ENV=production
ENV SCHEMA_DIR=/app/shared/events

USER node
CMD ["node", "dist/server.js"]
