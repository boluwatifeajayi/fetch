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

# Remove development dependencies. --config.confirmModulesPurge=false
# skips pnpm's interactive confirmation prompt, which otherwise aborts
# with ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY in a non-interactive
# Docker build. (No Prisma here, so unlike order-service, pruning is safe —
# there's no generated-artifact-gets-deleted problem to work around.)
RUN pnpm prune --prod --config.confirmModulesPurge=false

# Production stage
FROM node:20-alpine AS runner
WORKDIR /app
COPY --from=base /app/package.json ./
COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/dist ./dist

EXPOSE 3006
ENV PORT=3006
ENV NODE_ENV=production

CMD ["node", "dist/server.js"]
