#!/usr/bin/env bash
# LearnEN — restore PostgreSQL (and optionally MinIO) from a backup set.
#
# Usage:
#   bash deploy/restore.sh --postgres <postgres.dump> [--minio-dir <dir>] --yes
#
# --yes is mandatory: restore drops the public schema contents and overwrites
# the MinIO bucket mirror target. Test restores on a throwaway stack first —
# an untested backup is not a backup (see docs/PRODUCTION.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

step() { printf '\033[36m==> %s\033[0m\n' "$*"; }
die() { echo "!!  $*" >&2; exit 1; }

DUMP=""
MINIO_DIR=""
CONFIRM=0
while [ $# -gt 0 ]; do
  case "$1" in
    --postgres) shift; DUMP="${1:?'--postgres needs a file'}" ;;
    --minio-dir) shift; MINIO_DIR="${1:?'--minio-dir needs a directory'}" ;;
    --yes) CONFIRM=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
  shift
done

[ "$CONFIRM" -eq 1 ] || die "Refusing to restore without --yes (this overwrites current data)."
[ -n "$DUMP" ] && [ -s "$DUMP" ] || die "--postgres <dump> file missing or empty: ${DUMP:-<unset>}"
[ -z "$MINIO_DIR" ] || [ -d "$MINIO_DIR" ] || die "MinIO dir not found: $MINIO_DIR"
[ -f .env ] || die "Missing .env"

PROD=(docker compose -f compose.yaml -f compose.prod.yaml --profile ai --profile proxy)
# Registry overlay is appended by deploy.sh logic equivalence: restore uses
# the same image set as a normal deploy when GHCR variables are present.
if grep -qE '^GHCR_OWNER=' .env && [ -n "$(grep -E '^GHCR_OWNER=' .env | tail -1 | cut -d= -f2-)" ]; then
  PROD=(docker compose -f compose.yaml -f compose.prod.yaml -f compose.registry.yaml --profile ai --profile proxy)
fi

step "Stopping backend and AI engine"
"${PROD[@]}" stop backend ai-engine || true

step "Ensuring PostgreSQL is up"
"${PROD[@]}" up -d postgres
for _ in $(seq 1 30); do
  S="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$("${PROD[@]}" ps -q postgres)" 2>/dev/null || echo unknown)"
  [ "$S" = "healthy" ] && break
  sleep 2
done
[ "$S" = "healthy" ] || die "PostgreSQL did not become healthy (status: $S)"

if [ -n "$MINIO_DIR" ]; then
  step "Restoring MinIO bucket from $MINIO_DIR"
  set -a
  # shellcheck disable=SC1090
  . ./.env
  set +a
  ABS_MINIO="$(cd "$MINIO_DIR" && pwd)"
  docker run --rm --network learnen-infra_learnen-data \
    -v "${ABS_MINIO}:/backup:ro" \
    -e MINIO_ROOT_USER="${S3_ACCESS_KEY:?}" -e MINIO_ROOT_PASSWORD="${S3_SECRET_KEY:?}" \
    -e S3_BUCKET="${S3_BUCKET:-learnen}" \
    cgr.dev/chainguard/minio:latest@sha256:7cba7a29c46ea160cf4680fec4071732fb46837c2ef403bd322cd8ed8a7c2589 \
    /bin/sh -c 'MC_CONFIG_DIR=/tmp/.mc mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1 && mc mirror --overwrite /backup "local/$S3_BUCKET"'
fi

step "Restoring PostgreSQL from $DUMP (schema contents will be dropped)"
"${PROD[@]}" exec -T postgres sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"'
"${PROD[@]}" exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < "$DUMP"

step "Starting stack (migrate will bring the schema fully forward)"
"${PROD[@]}" up -d
"${PROD[@]}" ps
echo "Restore complete. Verify: ${PROD[*]} logs backend migrate"
