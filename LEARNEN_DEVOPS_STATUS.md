# LearnEN — DevOps Status & Production Readiness

**Updated:** 2026-12-06 · **Scope of this pass:** DevOps only — Git/GitHub structure, Docker/
Compose, CI/CD, deployment scripts, backups, security posture, docs. No application logic,
API behaviour, schemas, or frontend code were changed. **Nothing was committed, pushed,
deployed, or run on a server** (per instructions, awaiting your approval).

## Executive summary

| Area | Before | Now |
|---|---|---|
| Repository organization | Restructure uncommitted, no root Dependabot/attributes | Monorepo structure complete on disk; ready to stage (not staged) |
| CI/CD | Backend-only, x86_64, nested duplicate workflows | Root CI (backend, integration, AI, mobile, compose+scan) + multi-arch Docker→GHCR workflow |
| Production deployment | Manual `docker compose up` only | Bootstrap, preflight, deploy/rollback, models, backup/restore scripts + systemd timers |
| Security | Placeholder secrets could reach prod | Preflight rejects placeholders/short/reused secrets; segmented networks; dropped caps; limits |
| ARM64 (Oracle target) | Completely unverified | Manifests + wheels verified; **image builds still pending first native-ARM CI run** (see §3) |

**Assessment:** the configuration and automation are ready for a first controlled deployment
*once the external blockers in §5 clear* (your approval to commit/push → first GitHub CI run →
Oracle VM + DNS + real secrets + model bundle). It is **not yet proven in production** — no
server, push, or cloud build has happened in this pass, and nothing below claims otherwise.

## 1. Implemented fixes (by phase)

### Phase 1 — GitHub readiness & restructuring
- Root `.gitattributes` restored (`eol=lf` everywhere + binary rules) — Windows checkouts can
  no longer CRLF-corrupt `dev.sh`/Dockerfiles for the Linux VPS. Root `.editorconfig` added.
- `.gitignore` hardened: any-depth secret patterns (`*.pem/*.key/*.p12/*.jks/id_*`, `.secrets/`),
  `!.env.production.example` exception; nested `.env`, `models/`, `backups/*.dump` verified ignored.
- Dependabot relocated to root `.github/dependabot.yml` (npm backend+mobile, `uv` AI engine,
  docker ×2, github-actions); inert nested `backend/.github/` **deleted** (content merged up).
- Deprecated `backend/docker-compose.yml` (published DB ports on all interfaces) **deleted**.
  Root layered Compose (`base/dev/prod/gpu` + new `registry`) is the only stack.
- Git state now: 33 deletions / 6 modifications / 17 untracked top-level entries (the completed
  monorepo). `git add -n` dry-run: 593 entries, zero `.env`/model/dump leaks. **Index untouched.**

### Phase 2 — ARM64 Docker compatibility & multi-platform CI
- Base images pinned by multi-arch index digest in both Dockerfiles
  (`node:26-alpine@sha256:454d0b04…`, `python:3.12-slim@sha256:5b5fe805…`).
- New `.github/workflows/docker.yml`: builds backend + AI-engine for `linux/amd64`
  (`ubuntu-latest`) **and** `linux/arm64` (native `ubuntu-24.04-arm` runner), pushes per-arch
  images by digest on non-PR events, then merges single multi-arch GHCR manifests tagged
  `:<git-sha>` (immutable deploy tag), `:latest` (branch), `:<semver>` (`v*.*.*` tags).
  PRs build/cache only. Permissions scoped (`contents: read`, `packages: write` only where needed).

### Phase 3 — Production VPS preparation & deployment
- `compose.registry.yaml`: pull-only GHCR overlay (`GHCR_OWNER/GHCR_REPO/IMAGE_TAG`,
  `pull_policy: always`, `build: !reset null` — empirically verified against Compose merging).
- `deploy/bootstrap.sh` (idempotent): Docker Engine + Compose from Docker's repo (arch-aware),
  fail2ban, unattended-upgrades, `ufw` (SSH allowed before enable, then 80/443 tcp+udp),
  4 GiB swap, journald cap, optional `--install-timers`.
- `deploy/deploy.sh` (preflight → `git pull --ff-only` → GHCR pull or `--build` fallback →
  models-volume check → migrate-gated `up` → backend-health wait → dangling-image prune),
  `deploy/rollback.sh` (rewrites `IMAGE_TAG` with `.env` backup; warns migrations are forward-only),
  systemd units for daily backup + weekly prune.

### Phase 4 — Models, security, backups & recovery
- `deploy/preflight.sh`: rejects empty/`change-me-*`/`example.*` placeholders, secrets <32 chars,
  reused secrets (incl. JWT pair), URL-unsafe `DB_PASSWORD`, bad/duplicate domains,
  `S3_PUBLIC_ENDPOINT ≠ https://<STORAGE_DOMAIN>`, local/LAN CORS, localhost SMTP.
- `deploy/models.sh`: seeds `learnen-infra_ai_models` from a **SHA-256-required** tarball
  (`AI_MODELS_URL`/`AI_MODELS_SHA256`; `.tar.gz/.tgz/.tar/.zst`) or a local directory; refuses
  overwrite without `--force`; checks expected layout (`kokoro-82m/`, `alignment/`, `pronunciation/`).
- `deploy/backup.sh`: Postgres dump (existing ops service) + MinIO `mc mirror` on the data
  network → `backups/<UTC-ts>/`, 14-day timestamped retention, optional off-server rsync
  (`BACKUP_RSYNC_DEST`, loudly warned when unset). `deploy/restore.sh`: `--yes`-gated dual restore.
- `.env.production.example`: prod template with **empty** secret slots — production can no longer
  start life as a copied dev `.env`.
- **Network segmentation:** `learnen-data` (Postgres/Redis/MinIO/one-shots), `learnen-app`
  (backend↔AI, Caddy→backend, SMTP egress), `learnen-edge` (Caddy↔MinIO). `learnen-data` is
  `internal: true` **in the prod overlay only** — see bug found in §2.

### Phase 5 — GHCR pipeline & infrastructure hardening
- All third-party images digest-pinned (`postgres:18-alpine`, `redis:8-alpine`, `caddy:2-alpine`,
  `mailpit`, MinIO already was, helper `alpine:3.20` in dev/deploy scripts); Dependabot docker
  proposes refreshes. Node version drift documented (Dockerfile 26-alpine digest, CI `26`, `.nvmrc` 26.13.1).
- `compose.prod.yaml`: `cap_drop: ALL` + `no-new-privileges` + `/tmp` tmpfs for the two non-root
  app services (infra entrypoints keep privileges, documented), memory/CPU limits for
  backend/AI/Postgres/Redis/MinIO/Caddy (env-tunable `*_LIMIT`).
- Root `ci.yml` upgraded: `permissions: contents: read`, dummy `DATABASE_URL`/JWT env the
  backend's Prisma-generate steps require, new AI-engine job (uv lock check + tests),
  new mobile job (typecheck/lint/format/test), compose job now builds the AI image, validates
  the registry overlay, and runs Trivy HIGH/CRITICAL scans (report-only `continue-on-error`
  for the first runs — tighten after triage).

## 2. Validation results (actual, local)

| Check | Result |
|---|---|
| `docker compose config --quiet` — dev, prod, registry, gpu overlays | ✅ all exit 0 |
| `bash -n` on every `deploy/*.sh` + `dev.sh`; `dev.ps1` parse | ✅ clean |
| GitHub workflow/Dependabot YAML parse | ✅ |
| Preflight: synthetic good prod env / bad env / local dev `.env` | ✅ pass / ❌ 14 errors / ❌ 8 errors (dev env correctly fails the prod gate) |
| Infra smoke (segmented nets): Postgres/Redis/MinIO healthy, `minio-init` exit 0 | ✅ |
| Dev host ports on data network | ⚠️ **bug found & fixed**: `internal: true` in base silently dropped bindings (`docker port` empty, connect refused). Moved `internal` to prod overlay → bindings present, 5433/6379 connect ✅, prod still renders `internal: true` ✅ |
| Backend `runtime` image build (amd64, pinned base) + smoke | ✅ exit 0, Node v26.14.0, `dist/main.js` present, runs as uid 100 `nestjs` |
| AI-engine test suite (existing venv) | ✅ **84 passed** (validates the new CI job's premise; CI itself not run) |
| Backend/mobile test suites, Trivy, GitHub Actions | ⏳ not run locally — jobs defined, first run happens after push |
| `backup.sh` / `restore.sh` / `models.sh download` against a live stack | ⏳ syntax-verified only; not executed (no prod stack/bundle in this pass) |

## 3. ARM64 compatibility status (honest)

- **Third-party images:** via `docker buildx imagetools inspect`, the pinned indexes for
  Postgres 18, Redis 8, Caddy 2, Python 3.12, Node 26 **and the pinned MinIO digest `7cba7a29…`**
  all contain `linux/arm64` manifests. ✅
- **AI dependencies:** locked Torch 2.15.0 has a CPython-3.12 `manylinux_2_28_aarch64` wheel on
  PyPI (verified). Necessary, not sufficient. ✅/⏳
- **Backend image, ARM64:** local QEMU-emulated `buildx --platform linux/arm64` build exceeded the
  20-minute foreground timeout and was still pulling its base layer in the background; it was
  stopped intentionally. **Inconclusive — not a pass, not an identified Dockerfile failure.**
- **AI-engine image, ARM64:** not attempted locally (emulated Torch install would be far slower).
  **Unverified.**
- **Authoritative verification** is the first run of `.github/workflows/docker.yml` on GitHub's
  native ARM runners after an approved push (minutes, not hours). Do not size/buy the Oracle VM
  fleet around ARM until that run is green; the `--build` on-box fallback also remains unproven
  for the AI engine on ARM.

## 4. Exact deployment instructions (Oracle Cloud ARM64)

Full runbook: [`deploy/README.md`](deploy/README.md). Sequence:

```bash
# 0. Oracle side: Ampere Ubuntu VM (≈4 OCPU/24 GB), VCN ingress 22 (your IP only) + 80/443 tcp
#    (+443 udp optional). DNS: api.<domain>, storage.<domain> → VM IP.
sudo bash deploy/bootstrap.sh --install-timers        # Docker, ufw, swap, timers
sudo git clone <repo> /opt/learnen && cd /opt/learnen
cp .env.production.example .env && chmod 600 .env     # fill REAL secrets/domains/SMTP/GHCR_*
bash deploy/preflight.sh --require-registry           # must PASS
AI_MODELS_URL=https://<host>/learnen-models.tar.gz \
AI_MODELS_SHA256=<hex> bash deploy/models.sh download # or: models.sh local <dir>
bash deploy/models.sh status
bash deploy/deploy.sh --tag <git-sha>                 # GHCR pull deploy (migrate gates backend)
# Verify: compose ps healthy; https://<API_DOMAIN>/api/v1/health → 404 publicly (by design);
# internal: exec backend wget -qO- http://127.0.0.1:3000/api/v1/health/ready → 200
bash deploy/backup.sh                                 # test a backup, then a restore drill
```

Update: `deploy/deploy.sh --tag <new-sha>` · Rollback: `deploy/rollback.sh <prev-sha>`
(images only; restore a backup if migrations broke).

## 5. Remaining blockers & decisions (for the owner)

1. **Approval to stage/commit/push** — deliberately not done. Review `git status`
   (33 D / 6 M / 17 ??), then create the GitHub repo + remote. Root `LICENSE` not invented
   (legal choice; only matters if public).
2. **First GitHub run** — CI + Docker workflows are unexecuted; native-ARM builds and GHCR
   publishing are the gating proof for §3. `GHCR_OWNER/GHCR_REPO` must match the real repo.
3. **Real production inputs** — domains/DNS, SMTP relay, all secrets, CORS origin.
4. **Model bundle hosting** — publish `learnen-models.tar.*` somewhere downloadable + its
   SHA-256 (or plan the `scp`/`models.sh local` path). Without it the AI engine cannot start.
5. **Oracle provisioning** — VM + VCN rules (§4 step 0) and the backup/restore drill on the
   real host; set `BACKUP_RSYNC_DEST` or accept local-only backups.
6. **Follow-ups** — tighten Trivy to a hard gate after first green run; external uptime
   monitoring; `eas.json`/EAS release profiles for the mobile app (still absent);
   GPU remains a future separate x86 host (`docs/GPU_SETUP.md`, untested overlay).

## 6. Final production-readiness assessment

**Ready to publish to GitHub and attempt a first controlled deploy; not yet proven ready for
real users.** The DevOps layer is complete and locally validated where validation was possible
without a server or a push: layered Compose preserved, prod fail-closed posture, segmented
+ capped + limited services, scripted bootstrap/deploy/rollback/backup/restore/models, and
multi-arch CI→GHCR wiring. The remaining risks are explicitly external and verifiable in
order: commit/push approval → green native-ARM CI → VM/DNS/secrets/model bundle → deploy →
restore drill. Until those are done, treat ARM64 support and production operability as
*designed and locally smoke-tested*, not *demonstrated*.

*Supersedes the original audit in this file (kept in git history of the working copy at
audit time). Method: DevOps files only; read-only git inspection; local Docker/Compose/script
validation as tabled above. No secrets were printed or committed; dev `.env` untouched.*
