#!/usr/bin/env bash
# LearnEN — rollback to a previous GHCR image tag.
#
# Usage: bash deploy/rollback.sh <tag>     (git SHA, semver, or 'latest')
#
# Sets IMAGE_TAG in .env (previous .env is kept as .env.bak.<timestamp>),
# then re-deploys registry images. WARNING: database migrations are
# forward-only — rolling back code does NOT downgrade the schema. If the bad
# release included an incompatible migration, restore a database backup with
# deploy/restore.sh instead (see deploy/README.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TAG="${1:-}"
[ -n "$TAG" ] || { echo "Usage: bash deploy/rollback.sh <tag>" >&2; exit 2; }
case "$TAG" in
  *[!A-Za-z0-9._-]*|'') echo "Invalid tag: $TAG" >&2; exit 2 ;;
esac
[ -f .env ] || { echo "Missing .env" >&2; exit 1; }

step() { printf '\033[36m==> %s\033[0m\n' "$*"; }

PREV="$(grep -E '^IMAGE_TAG=' .env | tail -1 | cut -d= -f2- || true)"
echo "!!  Rolling back images: ${PREV:-<unset>} -> ${TAG}"
echo "!!  Database migrations are NOT rolled back. Continue? (Ctrl-C to abort)"
sleep 3

cp -p .env ".env.bak.$(date -u +%Y%m%dT%H%M%SZ)"
if grep -qE '^IMAGE_TAG=' .env; then
  # Rewrite only the IMAGE_TAG line; no other secret line is touched.
  sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=${TAG}|" .env
else
  printf '\nIMAGE_TAG=%s\n' "$TAG" >> .env
fi

step "Redeploying with IMAGE_TAG=${TAG}"
bash deploy/deploy.sh --no-git-pull --tag "$TAG"
echo "Rollback deployed. Previous tag was: ${PREV:-<unset>}"
