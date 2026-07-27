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

EXPOSE 3003
ENV PORT=3003
ENV NODE_ENV=production

USER node
CMD ["node", "dist/server.js"]
