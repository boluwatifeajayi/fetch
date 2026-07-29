FROM node:20-alpine AS base

# Install pnpm
RUN npm install -g pnpm

WORKDIR /app

# Copy lockfile, package config, and workspace config (pnpm-workspace.yaml's
# allowBuilds is what lets bcrypt's native addon actually compile below —
# without it in the build context yet, pnpm silently skips install scripts).
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml ./

# Install dependencies
RUN pnpm install

# Copy code
COPY . .

# Generate the Prisma client. Must happen after COPY (needs prisma/schema.prisma)
# and before the build (generated types are imported by TS source) — same
# ordering as order-service's Dockerfile.
RUN pnpm exec prisma generate

# Build code
RUN pnpm run build

# Deliberately NOT running `pnpm prune --prod` here: pnpm doesn't track
# `prisma generate`'s output as part of the @prisma/client package's known
# content, so prune deletes it — the container then crashes at startup
# with "Cannot find module '.prisma/client/default'" (same tradeoff
# order-service's Dockerfile documents).

# Production stage
FROM node:20-alpine AS runner
WORKDIR /app

# The official node image ships an unprivileged `node` user (uid 1000)
# out of the box — no need to create one. --chown on each copy so the
# final files are actually readable/writable by it, not just root.
COPY --from=base --chown=node:node /app/package.json ./
COPY --from=base --chown=node:node /app/node_modules ./node_modules
COPY --from=base --chown=node:node /app/dist ./dist

# NOTE: keys/ is in .dockerignore on purpose — the RS256 key pair must
# never be baked into an image layer. A real deployment mounts it at
# runtime (a secrets volume) rather than shipping it as a build
# artifact; not containerized in docker-compose.yml yet, so this isn't
# exercised today, but it will need a volume mount at
# JWT_PRIVATE_KEY_PATH/JWT_PUBLIC_KEY_PATH once it is.

EXPOSE 3001
ENV PORT=3001
ENV NODE_ENV=production

USER node
CMD ["node", "dist/server.js"]
