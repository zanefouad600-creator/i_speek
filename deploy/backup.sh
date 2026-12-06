#!/usr/bin/env bash
# LearnEN — scheduled backup: PostgreSQL dump + MinIO bucket mirror.
#
# Layout: backups/<UTC-timestamp>/postgres.dump and .../minio/<bucket files>.
# Retention: timestamped backup dirs older than BACKUP_RETENTION_DAYS
# (default 14) are deleted — only dirs matching the timestamp pattern, and
# only under ./backups. Off-server copy: set BACKUP_RSYNC_DEST (ssh target or
# local mount path) to rsync each finished backup set there; without it the
# backup is local-only (same disk — NOT a disaster recovery).
#
# Usage: bash deploy/backup.sh [--skip-minio]
# Run daily from deploy/systemd/learnen-backup.timer (bootstrap --install-timers).
# Redis (sessions/BullMQ state) is intentionally not backed up: it is
# reconstructable/cache-like state, unlike Postgres (system of record) and
# MinIO (user audio objects).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SKIP_MINIO=0
[ "${1:-}" = "--skip-minio" ] && SKIP_MINIO=1

step() { printf '\033[36m==> %s\033[0m\n' "$*"; }
die() { echo "!!  $*" >&2; exit 1; }

[ -f .env ] || die "Missing .env"
set -a
# shellcheck disable=SC1090
. ./.env
set +a

RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
RUN_DIR="backups/$TS"
mkdir -p "$RUN_DIR"

PROD=(docker compose -f compose.yaml -f compose.prod.yaml --profile ops)

step "PostgreSQL dump (via the ops backup service)"
mkdir -p backups
"${PROD[@]}" run --rm backup >/dev/null
LATEST_DUMP="$(ls -t backups/*.dump 2>/dev/null | head -1 || true)"
[ -n "$LATEST_DUMP" ] && [ -s "$LATEST_DUMP" ] || die "Postgres dump was not created."
mv "$LATEST_DUMP" "$RUN_DIR/postgres.dump"
echo "    $RUN_DIR/postgres.dump ($(du -h "$RUN_DIR/postgres.dump" | cut -f1))"

if [ "$SKIP_MINIO" -eq 1 ]; then
  step "Skipping MinIO mirror (--skip-minio)"
else
  step "MinIO bucket mirror (bucket: ${S3_BUCKET:-learnen})"
  mkdir -p "$RUN_DIR/minio"
  # mc runs on the data network so MinIO needs no published port (prod has none).
  docker run --rm --network learnen-infra_learnen-data \
    -v "${ROOT}/${RUN_DIR}/minio:/backup" \
    -e MINIO_ROOT_USER="${S3_ACCESS_KEY:?S3_ACCESS_KEY must be set in .env}" \
    -e MINIO_ROOT_PASSWORD="${S3_SECRET_KEY:?S3_SECRET_KEY must be set in .env}" \
    -e S3_BUCKET="${S3_BUCKET:-learnen}" \
    cgr.dev/chainguard/minio:latest@sha256:7cba7a29c46ea160cf4680fec4071732fb46837c2ef403bd322cd8ed8a7c2589 \
    /bin/sh -c 'MC_CONFIG_DIR=/tmp/.mc mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1 && mc mirror --overwrite "local/$S3_BUCKET" /backup'
  echo "    $RUN_DIR/minio ($(du -sh "$RUN_DIR/minio" | cut -f1))"
fi

if [ -n "${BACKUP_RSYNC_DEST:-}" ]; then
  step "Copying off-server to $BACKUP_RSYNC_DEST/learnen-$TS"
  command -v rsync >/dev/null || die "BACKUP_RSYNC_DEST is set but rsync is not installed."
  rsync -az "$RUN_DIR/" "${BACKUP_RSYNC_DEST%/}/learnen-${TS}/"
else
  echo "!!  BACKUP_RSYNC_DEST unset — this backup exists only on this disk." >&2
fi

step "Retention: deleting $RUN_DIR-pattern dirs older than ${RETENTION_DAYS}d"
for dir in backups/*/; do
  name="$(basename "$dir")"
  case "$name" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9]*Z)
      if [ -n "$(find "$dir" -maxdepth 0 -mtime "+${RETENTION_DAYS}")" ]; then
        echo "    removing $dir"
        rm -rf "$dir"
      fi ;;
  esac
done

step "Backup complete: $RUN_DIR"
ls -lh "$RUN_DIR"
