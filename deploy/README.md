# LearnEN — VPS deployment runbook (Oracle Cloud Ubuntu ARM64)

Applies to: Ubuntu 22.04/24.04 on Oracle Cloud **Ampere (ARM64)** or any
Ubuntu/Debian amd64/arm64 host. Everything runs via the layered Compose files
(`compose.yaml` + `compose.prod.yaml`, plus `compose.registry.yaml` when
pulling GHCR images). No application code is deployed by hand anywhere here.

## 0. Oracle Cloud prerequisites (outside the VM)

1. Create an **Ampere ARM64** instance (Ubuntu), sized for the AI engine:
   minimum practical shape ≈ **4 OCPU / 24 GB RAM** (models ≈1.5 GB weights
   plus Torch runtime in RAM, single worker). Smaller shapes risk OOM during
   model load — swap (step 2) is a safety net, not a fix.
2. VCN security list (or NSG) ingress: **22/tcp restricted to your IP**,
   **80/tcp**, **443/tcp** (443/udp optional, enables HTTP/3).
3. DNS: `api.<domain>` and `storage.<domain>` A/AAAA records → the instance IP.

## 1. Bootstrap the host (once)

```bash
sudo bash deploy/bootstrap.sh --install-timers
# installs Docker Engine + Compose (arch-aware), ufw (22/80/443),
# fail2ban, unattended-upgrades, 4 GiB swap, daily backup + weekly prune timers
```

Clone/copy the repo to **`/opt/learnen`** on the VPS (systemd units point
there; `--install-timers` rewrites the path to the actual repo location).

```bash
sudo git clone <your-repo-url> /opt/learnen   # or rsync/scp the tree
cd /opt/learnen
```

## 2. Production environment (once, VPS-only, never committed)

```bash
cp .env.production.example .env
chmod 600 .env
# Fill EVERY value: strong secrets (>=32 chars, see header of the template
# for the generator), API_DOMAIN, STORAGE_DOMAIN, ACME_EMAIL,
# S3_PUBLIC_ENDPOINT=https://<STORAGE_DOMAIN>, CORS_ORIGINS (real HTTPS
# origin), SMTP_HOST (real relay), AI_ENGINE_API_KEY,
# GHCR_OWNER / GHCR_REPO (must match the GitHub repo publishing images).
bash deploy/preflight.sh --require-registry   # must PASS before deploying
```

## 3. AI models (~1.5 GB, persistent volume)

Models live in the `learnen-infra_ai_models` Docker volume, never in git or
the image. Seed once, with integrity verification:

```bash
# Option A — download a bundle (SHA-256 is REQUIRED and verified):
AI_MODELS_URL=https://<host>/learnen-models.tar.gz \
AI_MODELS_SHA256=<sha256-hex> \
  bash deploy/models.sh download

# Option B — copy an existing local models/ dir to the VPS, then:
bash deploy/models.sh local /path/to/models

bash deploy/models.sh status   # expect kokoro-82m/, alignment/, pronunciation/
```

Skip this and the AI engine crash-loops by design
(`AI_ENGINE_ALLOW_MODEL_DOWNLOAD=false`).

## 4. Deploy

Registry mode (normal path — images built by GitHub Actions for
linux/amd64 + linux/arm64, pulled from GHCR; private packages need
`docker login ghcr.io` first):

```bash
bash deploy/deploy.sh --tag <git-sha-or-semver>
# or set IMAGE_TAG in .env and run: bash deploy/deploy.sh
```

Fallback while GHCR publishing is unavailable (builds on-box, slow):

```bash
bash deploy/deploy.sh --build
```

`deploy.sh` runs preflight, `git pull --ff-only`, pulls/builds, checks the
models volume is non-empty, starts the stack (the `migrate` one-shot gates
the backend), waits for backend health, and prunes dangling images.

Verify:

```bash
docker compose -f compose.yaml -f compose.prod.yaml -f compose.registry.yaml \
  --profile ai --profile proxy ps
curl -s -o /dev/null -w '%{http_code}\n' https://<API_DOMAIN>/api/v1/health
# ^ 404 is EXPECTED: Caddy deliberately blocks health probes publicly.
# Internal readiness (inside the app's network):
docker compose -f compose.yaml -f compose.prod.yaml -f compose.registry.yaml \
  --profile ai --profile proxy exec backend wget -qO- http://127.0.0.1:3000/api/v1/health/ready
```

First AI-engine start loads models on CPU and can take several minutes
(healthcheck grace is 600 s).

## 5. Backups (automated) and restore

With `--install-timers` (step 1), `learnen-backup.timer` runs daily:

```bash
bash deploy/backup.sh             # manual run anytime
# -> backups/<UTC-ts>/postgres.dump + backups/<UTC-ts>/minio/
# Retention 14d (BACKUP_RETENTION_DAYS). Set BACKUP_RSYNC_DEST in .env
# (ssh target or second disk) or backups exist ONLY on this disk.
```

Restore (destructive; `--yes` required; test on a throwaway stack first):

```bash
bash deploy/restore.sh --postgres backups/<ts>/postgres.dump \
  --minio-dir backups/<ts>/minio --yes
```

## 6. Update & rollback

```bash
bash deploy/deploy.sh --tag <new-sha>        # update (images pulled, migrate gates)
bash deploy/rollback.sh <previous-sha>       # rollback images + redeploy
```

Rollback changes **code/images only**. Database migrations are forward-only:
if a release broke the schema, restore a backup (step 5) instead.

## 7. Day-2 operations

| Task | Command |
|---|---|
| Status | `docker compose -f compose.yaml -f compose.prod.yaml -f compose.registry.yaml --profile ai --profile proxy ps` |
| Logs | same compose line + `logs -f backend ai-engine` |
| Config check | `bash deploy/preflight.sh --require-registry` |
| Manual backup | `bash deploy/backup.sh` |
| Model status | `bash deploy/models.sh status` |
| Prune (safe) | `docker image prune -f` (weekly timer does this; never `down -v`, never `system prune -a`) |

## Key properties of this setup

- Only Caddy publishes ports (80/443). Postgres/Redis/MinIO/AI are on
  segmented Docker networks; the data tier is `internal: true` in prod.
- TLS is automatic via Caddy/ACME once DNS points at the host.
- Secrets live only in the VPS `.env` (mode 600). Placeholder secrets are
  rejected by preflight and by the prod Compose overlay.
- GPU is a separate, future x86 host decision — see `docs/GPU_SETUP.md`.
