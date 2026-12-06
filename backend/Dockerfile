# syntax=docker/dockerfile:1

# LearnEN NestJS backend.
#
# Targets:
#   dev      - full dev dependencies, `nest start --watch`, used by compose.dev.yaml
#   migrate  - Prisma CLI + schema + migration history, one-shot migration runner
#   runtime  - production (default), prod dependencies only, non-root user

# Base images pinned by multi-arch index digest (linux/amd64 + linux/arm64);
# Dependabot's docker ecosystem proposes refreshes.
FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV HUSKY=0
RUN npm install -g pnpm@12.26.0
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

# ---- Build: compile once, keep dev dependencies for dev/migrate targets ----
FROM deps AS build
COPY . .
# Prisma needs a syntactically valid URL for client generation; no database
# connection is made by `prisma generate`.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm prisma generate
RUN pnpm nest build

# ---- Development: watch mode; source is bind-mounted by compose.dev.yaml ----
FROM build AS dev
ENV NODE_ENV=development
EXPOSE 3000
# `prestart:dev` regenerates the Prisma client, so a bind-mounted source tree
# always matches the mounted schema.
CMD ["pnpm", "start:dev"]

# ---- Migrations: idempotent `prisma migrate deploy`, exits when done ----
FROM build AS migrate
ENV NODE_ENV=production
CMD ["pnpm", "prisma", "migrate", "deploy"]

# ---- Production dependency set (pruned, not reinstalled) ----
FROM build AS prod
RUN pnpm prune --prod

# ---- Runtime ----
FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS runtime
ENV NODE_ENV=production
ENV PORT=3000
WORKDIR /app
RUN addgroup -S nodejs && adduser -S nestjs -G nodejs
COPY --from=prod --chown=nestjs:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=nestjs:nodejs /app/dist ./dist
COPY --from=build --chown=nestjs:nodejs /app/package.json ./package.json
USER nestjs
EXPOSE 3000
CMD ["node", "dist/main.js"]
