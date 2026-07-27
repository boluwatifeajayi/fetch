FROM node:20-alpine AS base

# Install pnpm
RUN npm install -g pnpm

WORKDIR /app

# Copy lockfile and package config
COPY package.json pnpm-lock.yaml* ./

# Install dependencies
RUN pnpm install

# Copy code
COPY . .

# Build code
RUN pnpm run build

# Remove development dependencies
RUN pnpm prune --prod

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
