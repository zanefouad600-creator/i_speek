#!/usr/bin/env bash
# LearnEN development wrapper for the Docker Compose stack (Linux / macOS /
# WSL / Git Bash). Expo/Metro intentionally stays on the host.
#
# Safe by design: `down` never passes `-v`, so named volumes and data survive.
# `.env` files are never overwritten by this script.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VOLUME_NAME="learnen-infra_ai_models"   # project name + volume key from compose.yaml
BUILD=0
AI=0
GPU=0
FORCE=0
RENEW=0

usage() {
  cat <<'EOF'
Usage: ./dev.sh <command> [options] [service...]

Commands:
  up              infra + backend + Mailpit (add --ai for the AI engine)
  down            stop containers (NEVER removes volumes)
  ps              container status
  logs [svc...]   follow logs
  restart [svc]   restart services
  migrate         apply Prisma migrations
  seed            run the Prisma seed
  models          copy learnen-ai-engine/models into the Docker volume
  models-status   show the model volume contents/size
  mobile-url      print EXPO_PUBLIC_API_URL for a physical phone
  config          validate the merged compose configuration
  doctor          environment checks
  shell           open a shell in the backend container

Options:
  --ai      enable the `ai` profile (CPU AI engine)
  --gpu     include compose.gpu.yaml (NVIDIA; needs TORCH_BACKEND + a CUDA image)
  --build   rebuild images before `up`
  --renew   recreate anonymous volumes (node_modules/dist); named data volumes are untouched
  --force   allow `models` to overwrite an existing model volume
EOF
}

COMMAND="${1:-help}"
[ $# -gt 0 ] && shift

SERVICES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --ai) AI=1 ;;
    --gpu) GPU=1 ;;
    --build) BUILD=1 ;;
    --force) FORCE=1 ;;
    --renew) RENEW=1 ;;
    -h|--help) usage; exit 0 ;;
    *) SERVICES+=("$1") ;;
  esac
  shift
done

compose() {
  local args=(compose -f "$ROOT/compose.yaml" -f "$ROOT/compose.dev.yaml")
  [ "$GPU" -eq 1 ] && args+=(-f "$ROOT/compose.gpu.yaml")
  args+=(--profile dev)
  [ "$AI" -eq 1 ] && args+=(--profile ai)
  ( cd "$ROOT" && docker "${args[@]}" "$@" )
}

assert_docker() {
  command -v docker >/dev/null 2>&1 || { echo "Docker is not installed." >&2; exit 1; }
  docker info >/dev/null 2>&1 || { echo "Docker daemon is not running." >&2; exit 1; }
}

assert_env() {
  [ -f "$ROOT/.env" ] || { echo "Missing .env. Copy .env.example to .env first." >&2; exit 1; }
}

lan_ip() {
  if command -v ip >/dev/null 2>&1; then
    ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}'
  elif command -v ipconfig >/dev/null 2>&1; then
    ipconfig | tr -d '\r' | awk '/IPv4/{print $NF; exit}'
  else
    hostname -I 2>/dev/null | awk '{print $1}'
  fi
}

step() { printf '\033[36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m!!  %s\033[0m\n' "$*"; }

case "$COMMAND" in
  up)
    assert_docker; assert_env
    up_args=(up -d)
    [ "$BUILD" -eq 1 ] && up_args+=(--build)
    [ "$RENEW" -eq 1 ] && up_args+=(--renew-anon-volumes)
    compose "${up_args[@]}"
    echo
    compose ps
    echo
    step "Backend API:  http://localhost:3000/api/v1"
    step "Health:       http://localhost:3000/api/v1/health/ready"
    [ "$AI" -eq 1 ] && step "AI engine:    http://localhost:8080/health" \
      || warn "AI engine is NOT running. Content processing needs it: ./dev.sh up --ai"
    step "Mailpit UI:   http://localhost:8025"
    step "MinIO API:    http://localhost:9000 (console: http://localhost:9001)"
    echo
    step "Expo/Metro stays on the host: cd MobileFrontend && pnpm start"
    step "Phone API URL: ./dev.sh mobile-url"
    ;;

  down)
    assert_docker
    # No -v here, ever: volumes hold the database, object storage and models.
    # Enable every profile so AI/proxy containers started earlier stop too.
    ( cd "$ROOT" && docker compose \
        -f "$ROOT/compose.yaml" -f "$ROOT/compose.dev.yaml" \
        --profile dev --profile ai --profile proxy down --remove-orphans )
    ;;

  ps)   assert_docker; compose ps ;;
  logs)
    assert_docker
    if [ ${#SERVICES[@]} -gt 0 ]; then
      compose logs -f --tail=200 "${SERVICES[@]}"
    else
      compose logs -f --tail=200
    fi
    ;;
  restart)
    assert_docker
    if [ ${#SERVICES[@]} -gt 0 ]; then
      compose restart "${SERVICES[@]}"
    else
      compose restart
    fi
    ;;
  migrate) assert_docker; assert_env; compose run --rm migrate ;;
  seed)    assert_docker; assert_env; compose run --rm --no-deps backend node prisma/seed.mjs ;;
  config)  assert_docker; assert_env; compose config --quiet; step "Compose configuration is valid." ;;
  shell)   assert_docker; compose exec backend sh ;;

  models)
    assert_docker
    src="$ROOT/learnen-ai-engine/models"
    [ -d "$src" ] || { echo "Model directory not found: $src" >&2; exit 1; }
    docker volume create "$VOLUME_NAME" >/dev/null
    existing="$(docker run --rm -v "$VOLUME_NAME:/dest" alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc sh -c 'ls -A /dest 2>/dev/null | wc -l' | tr -d ' \r')"
    if [ "$existing" != "0" ] && [ "$FORCE" -eq 0 ]; then
      warn "Volume '$VOLUME_NAME' already contains data ($existing entries)."
      warn "Re-run with --force to overwrite the model volume."
      exit 0
    fi
    step "Copying $src -> volume $VOLUME_NAME (about 1.5 GB)..."
    docker run --rm -v "$VOLUME_NAME:/dest" -v "$src:/src:ro" \
      alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc sh -c 'cp -a /src/. /dest/ && chown -R 10001:10001 /dest && du -sh /dest && ls -1 /dest'
    step "Models seeded. Start the engine with: ./dev.sh up --ai"
    ;;

  models-status)
    assert_docker
    if ! docker volume inspect "$VOLUME_NAME" >/dev/null 2>&1; then
      warn "Volume '$VOLUME_NAME' does not exist yet. Run: ./dev.sh models"
      exit 0
    fi
    docker run --rm -v "$VOLUME_NAME:/dest" alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc sh -c 'du -sh /dest; ls -1 /dest'
    ;;

  mobile-url)
    ip="$(lan_ip)"
    [ -n "$ip" ] || { echo "Could not detect a LAN IPv4 address." >&2; exit 1; }
    echo
    step "Put this in MobileFrontend/.env (never commit it):"
    printf '    EXPO_PUBLIC_API_URL=http://%s:3000/api/v1\n' "$ip"
    echo
    step "Android emulator instead of a phone? Use http://10.0.2.2:3000/api/v1"
    step "Then restart Expo with a cleared cache: cd MobileFrontend && pnpm start --clear"
    step "Also ensure S3_PUBLIC_ENDPOINT=http://$ip:9000 so audio URLs work on the phone"
    ;;

  doctor)
    step "Docker"
    docker version --format 'client={{.Client.Version}} server={{.Server.Version}}'
    docker compose version
    echo
    step "Required files"
    for f in .env compose.yaml compose.dev.yaml; do
      [ -f "$ROOT/$f" ] && echo "  ok   $f" || warn "missing $f"
    done
    echo
    step "LAN address for mobile"
    ip="$(lan_ip)"
    [ -n "$ip" ] && echo "  http://$ip:3000/api/v1" || warn "no LAN IPv4 detected"
    ;;

  help|*) usage ;;
esac
