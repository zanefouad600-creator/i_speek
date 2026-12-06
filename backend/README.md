# Learning English — Backend

Production-oriented NestJS foundation for the Learning English API.

This repository intentionally contains **infrastructure and tooling only**: a
single `GET /api/v1/health` endpoint, database connectivity, logging,
configuration, security middleware, Swagger, Docker Compose services, and the
test harness. No authentication, business modules, entities, AI integration,
uploads, or feature endpoints are implemented yet.

The FastAPI AI engine (`learnen-ai-engine/`) is an **independent external
service**. It is ignored by git, Docker, ESLint, and Prettier, and is not built
or modified by this repository.

---

## Stack

| Area                    | Choice                                      | Version                           |
| ----------------------- | ------------------------------------------- | --------------------------------- |
| Runtime                 | Node.js LTS                                 | 26.x (`>=26 <27`)                 |
| Package manager         | pnpm                                        | 12.26.0                           |
| Language                | TypeScript (strict, ESM)                    | 6.0.3                             |
| Framework               | NestJS                                      | 12.6.3                            |
| Database                | PostgreSQL                                  | 18 (container)                    |
| ORM                     | Prisma Client + `@prisma/adapter-pg` + `pg` | 7.10.1                            |
| Cache / queue substrate | Redis                                       | 8 (container)                     |
| Object storage          | MinIO (S3-compatible)                       | Chainguard build                  |
| Email (local)           | Mailpit                                     | latest                            |
| Logging                 | nestjs-pino + pino + pino-http + nestjs-cls | 5.3.2 / 10.4.0 / 11.0.0 / 7.1.0   |
| Validation              | class-validator + Joi                       | 0.15.1 / 18.3.2                   |
| API docs                | `@nestjs/swagger` + CLI plugin              | 12.1.3                            |
| Security                | helmet + `@nestjs/throttler`                | 8.3.0 / 6.8.0                     |
| HTTP client             | `@nestjs/axios` + axios + rxjs              | 12.0.2 / 1.22.0 / 7.8.2           |
| Health                  | `@nestjs/terminus`                          | 12.2.0                            |
| Testing                 | Jest + ts-jest + Supertest + Testcontainers | 30.5.2 / 29.4.15 / 7.3.2 / 12.2.2 |
| Quality                 | ESLint 10 + typescript-eslint + Prettier    | 10.16.0 / 8.74.0 / 3.10.2         |

All versions are pinned exactly (`save-exact=true`), and `pnpm-lock.yaml` is
committed.

> **Why TypeScript 6 instead of 7?** Nest CLI 12 depends on `typescript ~6.0.2`,
> `typescript-eslint` 8.74 supports `<6.1.0`, and `ts-jest` 29 supports `<7`.
> TypeScript 6.0.3 is the newest version compatible with the entire toolchain.

---

## Prerequisites

- Node.js 26 (`nvm use` reads `.nvmrc`)
- pnpm 12.26.0 (`corepack enable` or `npm i -g pnpm@12.26.0`)
- Docker Desktop / Docker Engine with Compose v2

---

## Quick start

> The Docker stack lives at the **repository root** (`../compose.yaml` +
> overlays). From the root run `./dev.ps1 up` (Windows) or `./dev.sh up`
> (Linux/macOS/WSL). The commands below run the API directly on the host.

```bash
# 1. Install exact dependencies
pnpm install --frozen-lockfile

# 2. Create local environment (never commit .env)
cp .env.example .env
# edit secrets in .env

# 3. Start the full stack from the repository root (recommended):
#    ../dev.ps1 up -Ai      or      ../dev.sh up --ai
#    For infrastructure only, this still works:
pnpm db:up

# 4. Generate the Prisma client and run the API on the host
pnpm prisma:generate
pnpm start:dev
```

The API listens on `http://localhost:3000`:

- Health: `GET http://localhost:3000/api/v1/health`
- Swagger UI: `http://localhost:3000/api/v1/docs`
- OpenAPI JSON: `http://localhost:3000/api/v1/docs-json`

`GET /api/v1/health` returns `200` only when PostgreSQL answers `SELECT 1`.
`/health/ready` additionally checks Redis and object storage. Swagger is off by
default when `NODE_ENV=production` (override with `SWAGGER_ENABLED=true`).

---

## Environment

Configuration is validated at boot by `src/config/env.validation.ts` (Joi).
Missing required values or malformed URLs/secrets fail fast instead of failing
later at runtime. See `.env.example` for every supported variable.

| Group                   | Variables                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Application             | `NODE_ENV`, `PORT`, `API_PREFIX`, `APP_URL`, `CORS_ORIGINS`                                                                                |
| PostgreSQL              | `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DATABASE_URL`, `DB_POOL_MAX`, `DB_CONNECTION_TIMEOUT_MS`, `DB_IDLE_TIMEOUT_MS` |
| Redis                   | `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`                                                                                               |
| Object storage          | `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE`, `MINIO_API_PORT`, `MINIO_CONSOLE_PORT`   |
| Auth (prepared, unused) | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`                                               |
| AI engine (external)    | `AI_ENGINE_BASE_URL`, `AI_ENGINE_API_KEY`, `AI_ENGINE_TIMEOUT`                                                                             |
| Email                   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `MAILPIT_UI_PORT`                                                     |
| Logging / HTTP          | `LOG_LEVEL`, `REQUEST_ID_HEADER`, `THROTTLE_TTL_MS`, `THROTTLE_LIMIT`                                                                      |

Notes:

- `.env` is git-ignored; `.env.example` contains placeholders only.
- If a native PostgreSQL already owns port `5432`, set `DB_PORT=5433` **and**
  change the port inside `DATABASE_URL` to match. The container still listens
  on `5432` internally.
- `CORS_ORIGINS` is a comma-separated allow-list. `*` is rejected when
  `NODE_ENV=production`.

---

## Scripts

| Script                              | Purpose                                            |
| ----------------------------------- | -------------------------------------------------- |
| `pnpm start:dev`                    | Watch-mode development server                      |
| `pnpm start:prod`                   | Run the compiled server (`node dist/main.js`)      |
| `pnpm build`                        | Generate Prisma client and compile with Nest CLI   |
| `pnpm typecheck`                    | `tsc --noEmit`                                     |
| `pnpm lint` / `pnpm lint:fix`       | ESLint, zero warnings allowed                      |
| `pnpm format` / `pnpm format:check` | Prettier write / verify                            |
| `pnpm test`                         | Unit tests (no database)                           |
| `pnpm test:cov`                     | Unit tests with coverage                           |
| `pnpm test:integration`             | Integration tests with a Testcontainers PostgreSQL |
| `pnpm prisma:generate`              | Regenerate the Prisma client                       |
| `pnpm prisma:validate`              | Validate `prisma/schema.prisma`                    |
| `pnpm prisma:format`                | Format the Prisma schema                           |
| `pnpm db:up` / `pnpm db:down`       | Start / stop the root Docker stack                 |

---

## Docker infrastructure

The compose stack lives at the repository root and also runs the backend,
the one-shot migration service and (behind the `ai` profile) the FastAPI engine.
There is no per-directory compose file; the root stack (`compose.yaml` plus
the `dev`/`prod`/`gpu`/`registry` overlays) is the only supported way to run
the infrastructure.

See the root [`README.md`](../README.md) and
[`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md) for the current service table,
ports, profiles and troubleshooting.

Infrastructure-only summary (project name `learnen-infra`):

| Service      | Image                             | Host port (dev overlay)                             | Health check             |
| ------------ | --------------------------------- | --------------------------------------------------- | ------------------------ |
| `postgres`   | `postgres:18-alpine`              | `127.0.0.1:${DB_PORT:-5433}`                        | `pg_isready`             |
| `redis`      | `redis:8-alpine`                  | `127.0.0.1:${REDIS_PORT:-6379}`                     | authenticated `PING`     |
| `minio`      | `cgr.dev/chainguard/minio:latest` | `${DEV_BIND_IP}:${MINIO_API_PORT:-9000}`, console `127.0.0.1:9001` | `mc ready` |
| `minio-init` | same MinIO image                  | —                                                   | one-shot bucket creation |
| `mailpit`    | `axllent/mailpit:latest`          | `127.0.0.1:${SMTP_PORT:-1025}`, UI `8025`           | `/livez`                 |

Services are segmented across dedicated bridge networks (`learnen-data` —
`internal: true` in production — `learnen-app`, and `learnen-edge` between
Caddy and MinIO) and persist data in named volumes (`postgres_data`,
`redis_data`, `minio_data`, `mailpit_data`, `ai_models`). Credentials and
ports come from the root `.env`.

> MinIO withdrew its public community images. The compose file uses
> Chainguard's maintained, freely pullable MinIO build, which also bundles the
> `mc` client used for health checks and bucket initialization.

The backend image is built from `Dockerfile` as a multi-stage, non-root runtime
image. Targets: `dev` (watch mode), `migrate` (Prisma CLI, one-shot) and
`runtime` (production). Compose builds it; a manual build is only needed for
debugging:

```bash
docker build -t learnen-backend --target runtime .
```

---

## Prisma

- `prisma/schema.prisma` uses the Prisma 7 `prisma-client` generator with
  `moduleFormat = "esm"` and writes to `src/generated/prisma` (git-ignored).
- `prisma.config.ts` loads `.env` and supplies `DATABASE_URL` to the CLI.
- `PrismaService` owns an explicit `pg.Pool` (max connections, connection
  timeout, idle timeout) and passes it through `PrismaPg`.
- The schema currently has **no models**. Add models with a migration in the
  feature phase; do not hand-edit the generated client.
- `pnpm-workspace.yaml` overrides Prisma's transitive `effect@3.20.0` to
  `3.22.1` to clear GHSA-7589-6fvf-x4pw. Remove the override once Prisma ships
  the patched pin itself.

```bash
pnpm prisma:generate
pnpm prisma:validate
```

---

## Security

- `helmet` sets security headers on every response.
- Global `ValidationPipe` with `whitelist`, `forbidNonWhitelisted`, and
  `transform` rejects unknown payload fields.
- `@nestjs/throttler` applies a global rate limit (`THROTTLE_LIMIT` per
  `THROTTLE_TTL_MS`).
- CORS is an explicit allow-list and cannot be wildcarded in production.
- Request correlation: `x-request-id` is reused when supplied, otherwise a UUID
  is generated, echoed in the response, and stored in CLS + pino logs.
- Logs redact `authorization`, `cookie`, and `x-api-key` headers.
- Swagger UI is served under the API prefix; restrict or disable it at the
  gateway in production if the API is public.
- `pnpm audit --audit-level high` is clean. The remaining moderate/low
  advisories are confined to development tooling (Jest's `minimatch`/`glob`
  and Testcontainers' `archiver`); they are absent from the production image
  and are tracked by Dependabot.

---

## Testing

```bash
pnpm test              # unit tests
pnpm test:integration  # Testcontainers PostgreSQL + Supertest
```

- Unit tests cover environment validation, CORS rules, and request-id
  resolution without external services.
- Integration tests start an isolated `postgres:18-alpine` container, point
  `DATABASE_URL` at it, boot the real `AppModule`, and assert the health
  endpoint and correlation header.
- Test environment defaults live in `test/setup-env.ts`; Jest configs are
  `test/jest-unit.json` and `test/jest-integration.json`.
- Jest runs in ESM mode (`node --experimental-vm-modules` + `ts-jest`).

---

## Code quality and CI

- ESLint flat config (`eslint.config.mjs`) with type-aware rules and
  `eslint-config-prettier` (formatting is owned by Prettier only).
- Prettier config in `.prettierrc`, ignore rules in `.prettierignore`.
- Husky `pre-commit` runs `lint-staged` (ESLint + Prettier on staged files).
- GitHub Actions (`.github/workflows/ci.yml`) runs:
  - install (`--frozen-lockfile`), Prisma validate, typecheck, lint,
    format check, unit tests, build, `pnpm audit --audit-level high`;
  - integration tests with Testcontainers;
  - production Docker image build and `docker compose config`.
- Dependabot (`.github/dependabot.yml`) updates npm packages, GitHub Actions,
  and Docker images weekly, grouped by ecosystem area.

---

## Project structure

```text
.
├── .github/
│   ├── dependabot.yml
│   └── workflows/ci.yml
├── .husky/pre-commit
├── prisma/
│   └── schema.prisma
├── src/
│   ├── config/            # env validation, CORS, logging, CLS, request id
│   ├── prisma/            # PrismaService (pg pool + adapter) and module
│   ├── app.controller.ts  # GET /api/v1/health
│   ├── app.module.ts      # root module wiring
│   └── main.ts            # bootstrap, helmet, CORS, pipes, Swagger
├── test/
│   ├── unit/              # pure unit tests
│   ├── integration/       # Testcontainers + Supertest
│   ├── jest-unit.json
│   ├── jest-integration.json
│   └── setup-env.ts
├── Dockerfile
├── prisma.config.ts
├── eslint.config.mjs
├── tsconfig.json
└── package.json
```

---

## Deliberately deferred

These are **not** installed or configured yet, by design:

CASL authorization, Socket.IO, BullMQ workers, Sentry, OpenTelemetry, FFmpeg,
Kafka, Kubernetes manifests, GraphQL, Elasticsearch.

Sentry and OpenTelemetry are the intended observability additions; the current
foundation provides structured logs and request correlation only. Redis is
provisioned now because caching/queue work is expected next.
