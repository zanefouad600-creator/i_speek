# Production

> This document describes the intended production topology. The repository does
> **not** deploy itself. Do not change DNS, open firewall ports or expose the
> stack publicly without explicit approval and a tested backup.

## Topology

```
Internet ──443──► Caddy ──► backend:3000        (API_DOMAIN)
                     └────► minio:9000          (STORAGE_DOMAIN)
```

Only Caddy publishes ports. PostgreSQL, Redis, MinIO's console and the AI
engine are reachable only on segmented internal Docker networks
(`learnen-data` — no external egress in production — plus `learnen-app` and
`learnen-edge`). Mailpit and all dev tooling are excluded (`dev` profile is
never enabled).

## Required environment

Start from `.env.example`. In production:

| Variable              | Requirement                                                        |
| --------------------- | ------------------------------------------------------------------ |
| `NODE_ENV`            | `production` (set by the overlay)                                  |
| `DB_*`, `DB_PASSWORD` | strong, unique                                                     |
| `REDIS_PASSWORD`      | strong, unique                                                     |
| `JWT_ACCESS_SECRET`   | ≥16 chars, random                                                  |
| `JWT_REFRESH_SECRET`  | ≥16 chars, random, different from access                           |
| `S3_ACCESS_KEY/SECRET`| strong, unique                                                     |
| `AI_ENGINE_API_KEY`   | **required**; shared secret for backend → engine                   |
| `S3_PUBLIC_ENDPOINT`  | `https://<STORAGE_DOMAIN>` (must be reachable by phones)           |
| `CORS_ORIGINS`        | the real app/web origin(s)                                         |
| `SMTP_*`              | a real relay; Mailpit does not exist in production                 |
| `API_DOMAIN`          | DNS name resolving to the host (Caddy issues the certificate)      |
| `STORAGE_DOMAIN`      | separate DNS name for object storage                               |
| `ACME_EMAIL`          | contact for ACME                                                    |

Generate secrets, for example:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

The overlay fails closed if `AI_ENGINE_API_KEY`, `S3_PUBLIC_ENDPOINT`,
`CORS_ORIGINS`, `SMTP_HOST`, `API_DOMAIN`, `STORAGE_DOMAIN` or `ACME_EMAIL` are
missing.

## Deploy

Use the scripts in `deploy/` (full runbook: `deploy/README.md`). On the
server, with ports 80/443 reachable and both DNS names resolved:

```bash
cp .env.production.example .env && chmod 600 .env   # fill real prod values
bash deploy/preflight.sh --require-registry         # rejects placeholders
bash deploy/models.sh download                      # or: models.sh local <dir>
bash deploy/deploy.sh --tag <git-sha>               # pulls GHCR images (multi-arch)
```

Fallback without GHCR: `bash deploy/deploy.sh --build` (builds on-box; slow
for the AI engine). The `migrate` service runs `prisma migrate deploy` and
must exit successfully before the backend starts. The backend image is
production-only (no dev dependencies, non-root user). Rollback:
`bash deploy/rollback.sh <previous-tag>` (images only — migrations are not
rolled back).

Do **not** use `docker compose down -v`. It deletes the database, object
storage and model volumes.

Network segmentation (base `compose.yaml`): `learnen-data` (Postgres,
Redis, MinIO, one-shots — `internal: true` in production, no external
egress), `learnen-app` (backend ↔ AI engine, Caddy → backend, carries SMTP
egress), `learnen-edge` (Caddy ↔ MinIO only). Backend/AI-engine run with
`cap_drop: ALL`, `no-new-privileges`, and memory/CPU limits from
`compose.prod.yaml` (tune via `*_MEMORY_LIMIT` / `*_CPU_LIMIT` in `.env`).

## TLS

Caddy obtains and renews certificates automatically once `API_DOMAIN` and
`STORAGE_DOMAIN` resolve to the host. It preserves the incoming `Host` header,
so MinIO validates presigned URLs signed against `S3_PUBLIC_ENDPOINT`.

If TLS is terminated elsewhere (load balancer), do not enable the `proxy`
profile; route to the backend port internally and set `S3_PUBLIC_ENDPOINT`
accordingly. The backend must still not be published publicly.

## Backups

PostgreSQL is the system of record for users, entitlements and content
metadata. MinIO holds audio objects. Back up both.

Automated (preferred): `bash deploy/backup.sh` writes
`backups/<UTC-timestamp>/postgres.dump` plus a MinIO bucket mirror, applies
14-day retention (`BACKUP_RETENTION_DAYS`), and copies off-server when
`BACKUP_RSYNC_DEST` is set. `deploy/systemd/learnen-backup.timer` (installed
by `bootstrap.sh --install-timers`) runs it daily. Restore with
`bash deploy/restore.sh --postgres <dump> --minio-dir <dir> --yes`.

Manual database dump (creates `./backups/*.dump` on the host):

```bash
docker compose -f compose.yaml -f compose.prod.yaml --profile ops run --rm backup
```

Restore into a fresh database:

```bash
docker compose -f compose.yaml -f compose.prod.yaml stop backend
docker compose -f compose.yaml -f compose.prod.yaml exec -T postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"'
docker compose -f compose.yaml -f compose.prod.yaml exec -T postgres \
  sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
  < backups/<file>.dump
docker compose -f compose.yaml -f compose.prod.yaml start backend
```

Object storage: mirror the bucket with `mc` from a machine that can reach the
S3 API, e.g. `mc mirror --overwrite remote/learnen ./minio-backup`. Restore with
`mc mirror` in the opposite direction. Keep model weights (`ai_models` volume)
out of routine backups; they are reproducible artefacts, not user data.

Test a restore on a throwaway stack before relying on it. An untested backup is
not a backup.

## Security checklist

- [ ] No `.env` committed; secrets stored in a secret manager where possible
- [ ] `bash deploy/preflight.sh --require-registry` passes (no placeholders, ≥32-char distinct secrets, HTTPS endpoints)
- [ ] `.env` on the VPS is mode `600`; dev workstation `.env` never copied to the VPS
- [ ] `AI_ENGINE_API_KEY` set; the AI engine has no published port
- [ ] PostgreSQL/Redis/MinIO console not published
- [ ] Caddy is the only public surface; health probes are not proxied
- [ ] Firewall allows only 22 (restricted), 80 and 443
- [ ] Docker daemon not exposed over TCP
- [ ] Backups scheduled and a restore has been verified
- [ ] `docker compose ps` shows no `dev`-profile services

## Known limitations

- Single backend process: the API and workers are co-located by design. Do not
  run multiple replicas.
- The AI engine runs one uvicorn worker (process-local model state and locks).
  Scale vertically or with a GPU; multiple workers would duplicate ~1.5 GB of
  weights in RAM.
- GPU mode is documented but untested on real hardware here.
- Multi-arch images are built by `.github/workflows/docker.yml`; the first
  ARM64 build on GitHub's native ARM runners is the authoritative ARM64
  verification (local emulated builds are not conclusive).
- Backups are only off-server if `BACKUP_RSYNC_DEST` is configured.
- The mobile app is not deployed by this stack; it is built and distributed
  through Expo/EAS separately.
