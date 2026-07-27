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

EXPOSE 3000
ENV PORT=3000
ENV NODE_ENV=production

USER node
CMD ["node", "dist/server.js"]
