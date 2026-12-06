# Development

## What runs where

| Component        | Where                    | Notes                                              |
| ---------------- | ------------------------ | -------------------------------------------------- |
| PostgreSQL 18    | Docker (`postgres`)      | host port `127.0.0.1:5433`, container port `5432`  |
| Redis 8          | Docker (`redis`)         | AOF on, `noeviction`, password required            |
| MinIO            | Docker (`minio`)         | API on LAN `:9000`, console loopback `:9001`       |
| Mailpit          | Docker (`mailpit`)       | `dev` profile only                                 |
| Backend (NestJS) | Docker (`backend`)       | hot reload via bind mount in the dev overlay       |
| Migrations       | Docker (`migrate`)       | one-shot `prisma migrate deploy`, gates the backend|
| AI engine        | Docker (`ai-engine`)     | `ai` profile, CPU by default                       |
| Expo / Metro     | **Host**                 | never a permanent container                        |

Compose project name is pinned to `learnen-infra`, so the existing volumes
(`learnen-infra_postgres_data`, `..._redis_data`, `..._minio_data`,
`..._mailpit_data`, `..._ai_models`) keep their data.

## Environment strategy

One root `.env` configures both Compose substitution and the backend container
(`env_file: .env`). Compose overrides container-hostile values:

| Variable             | Host / `.env`              | Inside Docker            |
| -------------------- | -------------------------- | ------------------------ |
| `DATABASE_URL`       | `@localhost:5433/...`      | `@postgres:5432/...`     |
| `REDIS_HOST`         | `localhost`                | `redis`                  |
| `S3_ENDPOINT`        | `http://localhost:9000`    | `http://minio:9000`      |
| `AI_ENGINE_BASE_URL` | `http://localhost:8080`    | `http://ai-engine:8080`  |
| `SMTP_HOST`          | `localhost`                | `mailpit` (dev overlay)  |

**Two S3 endpoints are deliberate:**

- `S3_ENDPOINT` — how the backend performs operations (put/get). Container
  internal: `http://minio:9000`.
- `S3_PUBLIC_ENDPOINT` — the host used when **signing** URLs for clients. For a
  physical phone this must be your LAN IP, e.g. `http://192.168.1.4:9000`.

If the phone cannot play audio, `S3_PUBLIC_ENDPOINT` is wrong or MinIO port
9000 is not reachable on the LAN.

Never commit `.env`. `AI_ENGINE_API_KEY`, `JWT_*`, database and MinIO
credentials are secrets. `EXPO_PUBLIC_*` values are bundled into the app — do
not put secrets there.

## AI engine models

The ~1.5 GB of weights (Kokoro voice model, Wav2Vec2, pronunciation model) are
**not** baked into the image. They live in the `learnen-infra_ai_models` Docker
volume mounted at `/app/models`.

Seed it once from the host copy:

```powershell
./dev.ps1 models           # refuses to overwrite unless -Force
./dev.ps1 models-status
```

```bash
./dev.sh models            # refuses to overwrite unless --force
./dev.sh models-status
```

Expected layout:

```
/app/models/
  kokoro-82m/            config.json, kokoro-v1_0.pth, voices/
  alignment/wav2vec2-base-960h/
  pronunciation/
```

Runtime downloads are disabled (`LEARNEN_PRONUNCIATION_ALLOW_DOWNLOAD=false`),
so a missing model fails fast instead of silently fetching it.

The engine loads both Kokoro and Wav2Vec2 at startup and does not accept
connections until they are ready. With `LEARNEN_FAIL_ON_MODEL_ERROR=true` (the
compose default) a load failure exits the container instead of serving a
degraded engine. The Docker healthcheck uses `start_period: 600s`; on a slow CPU
the first start can take several minutes.

## Startup order

`postgres`, `redis`, `minio` (healthy) → `migrate` (completed) → `backend`.
The backend readiness probe (`/api/v1/health/ready`) checks PostgreSQL, Redis
and object storage; dependencies' names are logged but never returned to
clients.

The legacy `/api/v1/health` still checks only PostgreSQL for older clients.

## Hot reload

`compose.dev.yaml` mounts `./backend` at `/app` and masks `node_modules` with an
anonymous volume, so Linux modules from the image are used instead of a Windows
install. `prestart:dev` regenerates the Prisma client against the mounted schema.

## Local (non-Docker) backend

The host still works:

```powershell
cd backend
pnpm install
pnpm start:dev
```

Use `DB_PORT=5433`, `S3_ENDPOINT=http://localhost:9000`, and Redis as configured.
Do not run the host backend and the container backend at the same time against
the same database/queues: both would process BullMQ jobs and outbox events.

If the containerized AI engine has a non-empty `AI_ENGINE_API_KEY`, the host
backend must present the same value. The host process reads `backend/.env`, so
set `AI_ENGINE_API_KEY` there too (or point the host backend at the root `.env`
and override the container-internal hostnames).

## Troubleshooting

**Port already allocated** — a native PostgreSQL on `5432` is fine; the stack
uses `5433`. If 5433/6379/9000/3000 are taken, run `./dev.ps1 doctor` and stop
the conflicting process or change the host port in `.env` (and `DATABASE_URL`).

**`DB_USER must be set in .env`** — you are in a directory without a `.env`, or
`.env` is incomplete. Run the wrappers from the repository root.

**Readiness 503** — check `./dev.ps1 logs backend`; the failing dependency is
logged there. Verify MinIO credentials and that the bucket exists (the
`minio-init` one-shot creates it).

**AI engine unhealthy** — models missing from the volume (`./dev.ps1
models-status`) or not enough RAM. CPU inference is slow but supported.

**Phone cannot reach the API** — use `./dev.ps1 mobile-url`, put that exact URL
in `MobileFrontend/.env`, restart Expo with `--clear`, and make sure the Windows
firewall allows port 3000/9000 on the private network.

**Changes not picked up** — Metro caches aggressively: `pnpm start --clear`.
For the backend, the container watches source; rebuild only when
`package.json`/lockfile or the Dockerfile change (`./dev.ps1 up -Build`).

**`prisma: not found` / missing dev tools in the backend container** — the
anonymous `node_modules` volume was created by an older image (for example the
production target, which has no dev dependencies). Recreate the anonymous
volumes (named data volumes are untouched):

```powershell
./dev.ps1 up -Renew
```

```bash
./dev.sh up --renew
```

**First dev start is slow** — the container runs `prisma generate` and
`nest start --watch` against the bind-mounted source; on Windows/OneDrive the
first compile can take 30–60 seconds before the readiness probe turns green.
