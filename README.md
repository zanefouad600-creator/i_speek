# LearnEN

English-learning platform with three applications:

| Path                | App                    | Stack                                     |
| ------------------- | ---------------------- | ----------------------------------------- |
| `backend/`          | REST API + workers     | NestJS 12, Prisma 7, BullMQ, PostgreSQL 18 |
| `learnen-ai-engine/`| AI services            | FastAPI, Kokoro TTS, Wav2Vec2 alignment   |
| `MobileFrontend/`   | Mobile client          | Expo SDK 58 / React Native                |

## Architecture at a glance

```
Phone (Expo Go / dev build)
   │  LAN HTTP(S)
   ▼
backend (NestJS API + BullMQ workers + outbox dispatcher)  ──►  ai-engine (FastAPI, CPU)
   │            │            │                                      │
   ▼            ▼            ▼                                      ▼
PostgreSQL    Redis       MinIO (S3)                        /app/models volume
                                ▲
                                │ signed URLs (S3_PUBLIC_ENDPOINT)
                              Phone
```

`backend` is a **single process** on purpose: the API, BullMQ workers, outbox
dispatcher and recovery scheduler are singletons. Do not scale it to multiple
replicas without redesigning job ownership.

Expo/Metro runs on the **host**, never as a permanent container.

## Prerequisites

- Docker Desktop (or Docker Engine + Compose v2)
- Node.js 26 and pnpm 12 (backend on the host, optional for tests)
- Expo CLI via `pnpm` in `MobileFrontend/`
- No GPU required (CPU is the default AI-engine mode)

## Quick start

```powershell
# Windows
Copy-Item .env.example .env
# edit .env: replace every change-me value, set S3_PUBLIC_ENDPOINT to your LAN IP

./dev.ps1 doctor
./dev.ps1 models      # one-time: copy ~1.5 GB of weights into the Docker volume
./dev.ps1 up -Ai      # infra + backend + Mailpit + AI engine
./dev.ps1 mobile-url  # prints the EXPO_PUBLIC_API_URL for a phone
```

```bash
# Linux / macOS / WSL / Git Bash
cp .env.example .env
./dev.sh doctor
./dev.sh models
./dev.sh up --ai
./dev.sh mobile-url
```

Then start the app on the host:

```bash
cd MobileFrontend
pnpm install
pnpm start
```

Endpoints once the stack is up:

| Service    | URL                                        |
| ---------- | ------------------------------------------ |
| API        | http://localhost:3000/api/v1               |
| Readiness  | http://localhost:3000/api/v1/health/ready  |
| Mailpit    | http://localhost:8025                      |
| MinIO API  | http://localhost:9000                      |
| MinIO UI   | http://localhost:9001 (loopback only)      |
| AI engine  | http://localhost:8080/health               |

## Common commands

```powershell
./dev.ps1 up              # infra + backend + Mailpit
./dev.ps1 up -Ai          # also the CPU AI engine
./dev.ps1 up -Ai -Build   # rebuild images
./dev.ps1 ps
./dev.ps1 logs backend
./dev.ps1 migrate
./dev.ps1 seed
./dev.ps1 down            # containers stop; volumes and data are preserved
```

`down` never passes `-v`. The database, object storage, mail and model volumes
survive. See `docs/DEVELOPMENT.md` for details.

## Documentation

- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — services, env strategy, models, troubleshooting
- [`docs/PRODUCTION.md`](docs/PRODUCTION.md) — production deployment, TLS, backups, restore
- [`docs/GPU_SETUP.md`](docs/GPU_SETUP.md) — optional NVIDIA setup (untested here)
- [`MobileFrontend/README.md`](MobileFrontend/README.md) — Expo URL strategy

## Repository layout

```
compose.yaml          base stack (all environments)
compose.dev.yaml      development overlay (ports, live reload, Mailpit)
compose.prod.yaml     production overlay (TLS proxy, no dev tools)
compose.gpu.yaml      optional GPU overlay
infra/Caddyfile       production reverse proxy
dev.ps1 / dev.sh      safe wrappers
.env.example          canonical environment template
docs/                 operations documentation
```
