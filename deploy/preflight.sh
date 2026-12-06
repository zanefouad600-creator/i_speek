#!/usr/bin/env bash
# LearnEN — production environment preflight.
#
# Validates the VPS .env before any deploy: required secrets present, no
# placeholder values (change-me-*, example.com), no localhost surprises,
# strong distinct secrets, HTTPS public endpoints consistent with domains.
# The local development .env intentionally FAILS this check — it is a
# production-only gate, run by deploy/deploy.sh.
#
# Usage:
#   bash deploy/preflight.sh [--require-registry]
#   PREFLIGHT_ENV_FILE=/path/to/.env bash deploy/preflight.sh   # test override
#
# Exit 0 = safe to deploy. Placeholders fail closed: a copied .env.example
# must never reach production.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${PREFLIGHT_ENV_FILE:-$ROOT/.env}"
REQUIRE_REGISTRY=0
for arg in "$@"; do
  case "$arg" in
    --require-registry) REQUIRE_REGISTRY=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

FAILURES=0
WARNINGS=0
fail() { echo "FAIL  $*"; FAILURES=$((FAILURES + 1)); }
warn() { echo "WARN  $*"; WARNINGS=$((WARNINGS + 1)); }
ok()   { echo "ok    $*"; }

[ -f "$ENV_FILE" ] || { echo "FAIL  env file not found: $ENV_FILE" >&2; exit 1; }
echo "==> Preflight against $ENV_FILE"

# Load KEY=VALUE pairs (operator-owned file; values must be shell-safe, which
# the base64url secrets in docs are). Never print secret values.
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

value_of() { eval "printf '%s' \"\${$1:-}\""; }

check_required() {
  local key value
  for key in "$@"; do
    value="$(value_of "$key")"
    case "$value" in
      "") fail "$key is empty/missing" ;;
      *change-me*|*example.com*|*example.org*) fail "$key still contains a placeholder value" ;;
      *) ok "$key set" ;;
    esac
  done
}

check_secret() {
  local key value len
  for key in "$@"; do
    value="$(value_of "$key")"
    len=${#value}
    if [ -z "$value" ]; then
      continue # already reported by check_required
    elif [ "$len" -lt 32 ]; then
      fail "$key is only ${len} chars (need >= 32 random chars; generate 48-byte base64url)"
    fi
    # DB credentials are embedded into DATABASE_URL: URL-unsafe chars break it.
    if [ "$key" = "DB_PASSWORD" ]; then
      case "$value" in
        *[@:/\#\?\%\ ]*) fail "DB_PASSWORD contains URL-unsafe characters (@ : / # ? % space)" ;;
      esac
    fi
  done
}

check_required DB_USER DB_NAME DB_PASSWORD REDIS_PASSWORD \
  JWT_ACCESS_SECRET JWT_REFRESH_SECRET S3_ACCESS_KEY S3_SECRET_KEY \
  AI_ENGINE_API_KEY API_DOMAIN STORAGE_DOMAIN ACME_EMAIL \
  S3_PUBLIC_ENDPOINT CORS_ORIGINS SMTP_HOST

check_secret DB_PASSWORD REDIS_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET \
  S3_SECRET_KEY AI_ENGINE_API_KEY

# JWT secrets must differ from each other and from infrastructure secrets.
if [ -n "${JWT_ACCESS_SECRET:-}" ] && [ "$JWT_ACCESS_SECRET" = "${JWT_REFRESH_SECRET:-}" ]; then
  fail "JWT_ACCESS_SECRET and JWT_REFRESH_SECRET are identical"
fi
for a in JWT_ACCESS_SECRET JWT_REFRESH_SECRET; do
  for b in DB_PASSWORD REDIS_PASSWORD S3_SECRET_KEY AI_ENGINE_API_KEY; do
    if [ -n "$(value_of "$a")" ] && [ "$(value_of "$a")" = "$(value_of "$b")" ]; then
      fail "$a reuses the value of $b"
    fi
  done
done

HOST_RE='^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$'
for key in API_DOMAIN STORAGE_DOMAIN; do
  value="$(value_of "$key")"
  if [ -n "$value" ] && ! [[ "$value" =~ $HOST_RE ]]; then
    fail "$key is not a valid hostname: $value"
  fi
done
if [ -n "${API_DOMAIN:-}" ] && [ "$API_DOMAIN" = "${STORAGE_DOMAIN:-}" ]; then
  fail "API_DOMAIN and STORAGE_DOMAIN must be different hostnames"
fi
case "${ACME_EMAIL:-}" in
  *@*.*) : ;;
  "") : ;; # already reported
  *) fail "ACME_EMAIL does not look like an email address" ;;
esac

if [ -n "${S3_PUBLIC_ENDPOINT:-}" ] && [ -n "${STORAGE_DOMAIN:-}" ]; then
  if [ "$S3_PUBLIC_ENDPOINT" != "https://${STORAGE_DOMAIN}" ]; then
    fail "S3_PUBLIC_ENDPOINT must be exactly https://${STORAGE_DOMAIN} (got: $S3_PUBLIC_ENDPOINT)"
  else
    ok "S3_PUBLIC_ENDPOINT matches STORAGE_DOMAIN over HTTPS"
  fi
fi

case "${CORS_ORIGINS:-}" in
  "") : ;;
  *localhost*|*127.0.0.1*|*192.168.*) fail "CORS_ORIGINS contains a local/LAN origin — use the real HTTPS app origin" ;;
  https://*) ok "CORS_ORIGINS uses HTTPS" ;;
  *) fail "CORS_ORIGINS must start with https://" ;;
esac

case "${SMTP_HOST:-}" in
  localhost|127.0.0.1|mailpit) fail "SMTP_HOST points at a local relay ($SMTP_HOST) — set the real production relay" ;;
esac

if [ "${SWAGGER_ENABLED:-false}" = "true" ]; then
  warn "SWAGGER_ENABLED=true in .env (compose.prod.yaml forces it off; keep the file honest)"
fi
if [ "${LOG_LEVEL:-info}" = "debug" ]; then
  warn "LOG_LEVEL=debug in production — set to info"
fi
if [ "$REQUIRE_REGISTRY" -eq 1 ]; then
  check_required GHCR_OWNER
fi

# Host sanity: Docker present; warn (not fail) on non-ARM hosts because the
# primary target is Oracle ARM64 while local dry-runs may be x86_64.
command -v docker >/dev/null 2>&1 || fail "docker CLI not found (run deploy/bootstrap.sh)"
case "$(uname -m)" in
  aarch64|arm64) ok "host architecture $(uname -m): matches Oracle ARM64 target" ;;
  x86_64|amd64)  warn "host is x86_64 — production target is ARM64 (linux/arm64 images); intentional?" ;;
  *)             warn "unrecognised host architecture: $(uname -m)" ;;
esac

# .env permission hygiene (Linux stat; skipped where stat -c is unavailable).
PERMS="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || echo '')"
if [ -n "$PERMS" ] && [ "$PERMS" -gt 600 ] 2>/dev/null; then
  warn "$ENV_FILE mode is $PERMS — production secrets should be 600 (chmod 600 .env)"
fi

echo
if [ "$FAILURES" -gt 0 ]; then
  echo "PREFLIGHT FAILED: $FAILURES error(s), $WARNINGS warning(s). Refusing to deploy."
  exit 1
fi
echo "PREFLIGHT PASSED ($WARNINGS warning(s))."
