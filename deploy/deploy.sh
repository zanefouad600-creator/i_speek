#!/usr/bin/env bash
# LearnEN — production deploy on the VPS.
#
# Default path (registry): pull multi-arch GHCR images for IMAGE_TAG and roll
# the stack. Use --build to build images on-box instead (slow for the AI
# engine; only as a fallback while GHCR publishing is unavailable).
#
# Usage:
#   bash deploy/deploy.sh [--tag <sha|semver|latest>] [--build] [--no-git-pull]
#
# The migrate one-shot gates the backend (prisma migrate deploy), named
# volumes are never touched by this script, and `down -v` is never used.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BUILD=0
GIT_PULL=1
TAG_OVERRIDE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --build) BUILD=1 ;;
    --no-git-pull) GIT_PULL=0 ;;
    --tag) shift; TAG_OVERRIDE="${1:?'--tag needs a value'}" ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

step() { printf '\033[36m==> %s\033[0m\n' "$*"; }
die() { echo "!!  $*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Docker is not installed (run deploy/bootstrap.sh)."
[ -f .env ] || die "Missing .env — create it from .env.production.example first (never commit it)."

step "Validating production environment"
if [ "$BUILD" -eq 1 ]; then
  bash deploy/preflight.sh
else
  bash deploy/preflight.sh --require-registry
fi

if [ "$GIT_PULL" -eq 1 ] && [ -d .git ]; then
  step "Updating checkout (git pull --ff-only)"
  git pull --ff-only || die "git pull failed (dirty tree?). Fix manually or re-run with --no-git-pull."
fi

if [ "$BUILD" -eq 1 ]; then
  COMPOSE=(docker compose -f compose.yaml -f compose.prod.yaml --profile ai --profile proxy)
  step "Building images on-box (--build)"
else
  [ -n "$TAG_OVERRIDE" ] && export IMAGE_TAG="$TAG_OVERRIDE"
  COMPOSE=(docker compose -f compose.yaml -f compose.prod.yaml -f compose.registry.yaml --profile ai --profile proxy)
  step "Pulling GHCR images (IMAGE_TAG=${IMAGE_TAG:-latest})"
  "${COMPOSE[@]}" pull backend migrate ai-engine || die "Image pull failed — check GHCR_OWNER/GHCR_REPO/IMAGE_TAG in .env and docker login."
fi

step "Checking AI models volume"
MODEL_ENTRIES="$(docker run --rm -v learnen-infra_ai_models:/models \
  alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc \
  sh -c 'ls -A /models 2>/dev/null | wc -l' | tr -d ' \r')"
[ "$MODEL_ENTRIES" != "0" ] || die "AI models volume is empty. Provision first: bash deploy/models.sh <source> (see deploy/README.md)."
echo "    $MODEL_ENTRIES entr(ies) present"

step "Starting stack (migrate runs first and gates the backend)"
UP_ARGS=(up -d --remove-orphans)
[ "$BUILD" -eq 1 ] && UP_ARGS+=(--build)
"${COMPOSE[@]}" "${UP_ARGS[@]}"

step "Waiting for backend health (up to 5 min; AI model load can take ~10 min)"
BACKEND_ID="$("${COMPOSE[@]}" ps -q backend)"
for _ in $(seq 1 60); do
  STATUS="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$BACKEND_ID" 2>/dev/null || echo unknown)"
  [ "$STATUS" = "healthy" ] && break
  sleep 5
done
[ "$STATUS" = "healthy" ] || die "Backend did not become healthy (status: $STATUS). Inspect: ${COMPOSE[*]} logs backend"

docker image prune -f >/dev/null 2>&1 || true

step "Deployed. Status:"
"${COMPOSE[@]}" ps
echo
echo "    API:      https://${API_DOMAIN:-<API_DOMAIN>}/api/v1  (health probes are 404 publicly, by design)"
echo "    Storage:  https://${STORAGE_DOMAIN:-<STORAGE_DOMAIN>}"
echo "    Logs:     ${COMPOSE[*]} logs -f backend ai-engine"
echo "    Rollback: bash deploy/rollback.sh <previous-tag>   (database migrations are NOT rolled back)"
