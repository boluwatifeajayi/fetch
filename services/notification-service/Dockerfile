# Build context is the repo root (see docker-compose.yml), not this
# directory — needed so shared/events (copied into the runner stage
# below) is reachable at all.
FROM node:20-alpine AS base

# Install pnpm
RUN npm install -g pnpm

WORKDIR /app

# Copy lockfile and package config
COPY services/notification-service/package.json services/notification-service/pnpm-lock.yaml* ./

# Install dependencies
RUN pnpm install

# Copy code
COPY services/notification-service/. .

# Build code
RUN pnpm run build

# Remove development dependencies. --config.confirmModulesPurge=false
# skips pnpm's interactive confirmation prompt, which otherwise aborts
# with ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY in a non-interactive
# Docker build. (No Prisma here, so unlike order-service, pruning is safe —
# there's no generated-artifact-gets-deleted problem to work around.)
RUN pnpm prune --prod --config.confirmModulesPurge=false

# Production stage
FROM node:20-alpine AS runner
WORKDIR /app

# The official node image ships an unprivileged `node` user (uid 1000)
# out of the box — no need to create one. --chown on each copy so the
# final files are actually readable/writable by it, not just root.
COPY --from=base --chown=node:node /app/package.json ./
COPY --from=base --chown=node:node /app/node_modules ./node_modules
COPY --from=base --chown=node:node /app/dist ./dist
# Message contracts (see src/events/schema-validator.ts) — see
# order-service's identical-in-spirit Dockerfile for the full rationale.
COPY --chown=node:node shared/events ./shared/events

EXPOSE 3006
ENV PORT=3006
ENV NODE_ENV=production
ENV SCHEMA_DIR=/app/shared/events

USER node
CMD ["node", "dist/server.js"]
