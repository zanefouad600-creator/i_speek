#!/usr/bin/env bash
# LearnEN — AI model provisioning into the Docker volume.
#
# Model weights (~1.5 GB) are NOT in git and NOT baked into the image; they
# live in the learnen-infra_ai_models volume (/app/models in the container).
# This script seeds that volume on a fresh VPS by either:
#   1. downloading a tarball (tar.gz/tgz/tar/zst) and verifying its SHA-256
#      against a REQUIRED checksum (AI_MODELS_SHA256 or the <sha256> argument), or
#   2. copying an existing local models directory (e.g. scp/assemble on-box).
#
# Usage:
#   bash deploy/models.sh download [<url>] [<sha256>] [--force]
#       URL/checksum default to $AI_MODELS_URL / $AI_MODELS_SHA256.
#       refuses to run without a sha256 — integrity is not optional.
#   bash deploy/models.sh local [<dir>] [--force]
#       default dir: ./learnen-ai-engine/models
#   bash deploy/models.sh status
#
# Refuses to overwrite a non-empty volume unless --force is given.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VOLUME="learnen-infra_ai_models"
ALPINE="alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc"
# uid of appuser in the AI image (learnen-ai-engine/Dockerfile).
APP_UID=10001

step() { printf '\033[36m==> %s\033[0m\n' "$*"; }
die() { echo "!!  $*" >&2; exit 1; }
warn() { echo "!!  $*" >&2; }

[ $# -ge 1 ] || { echo "Usage: models.sh <download|local|status> [args] [--force]" >&2; exit 2; }
CMD="$1"; shift
FORCE=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    *) ARGS+=("$arg") ;;
  esac
done

volume_entries() {
  docker run --rm -v "${VOLUME}:/dest" "$ALPINE" \
    sh -c 'ls -A /dest 2>/dev/null | wc -l' | tr -d ' \r'
}

seed_volume() {
  local src="$1"
  [ -d "$src" ] || die "Source directory not found: $src"
  docker volume create "$VOLUME" >/dev/null
  local existing
  existing="$(volume_entries)"
  if [ "$existing" != "0" ] && [ "$FORCE" -ne 1 ]; then
    die "Volume $VOLUME already contains $existing entr(ies). Re-run with --force to overwrite."
  fi
  step "Seeding $VOLUME from $src"
  docker run --rm -v "${VOLUME}:/dest" -v "${src}:/src:ro" "$ALPINE" \
    sh -c 'cp -a /src/. /dest/ && chown -R 10001:10001 /dest && du -sh /dest >/dev/null && ls -1 /dest'
  step "Verify layout (expect kokoro-82m/, alignment/, pronunciation/)"
  docker run --rm -v "${VOLUME}:/dest" "$ALPINE" sh -c 'du -sh /dest; ls -1 /dest'
}

case "$CMD" in
  download)
    URL="${ARGS[0]:-${AI_MODELS_URL:-}}"
    SHA="${ARGS[1]:-${AI_MODELS_SHA256:-}}"
    [ -n "$URL" ] || die "No URL: pass <url> or set AI_MODELS_URL."
    [ -n "$SHA" ] || die "No SHA-256: pass <sha256> or set AI_MODELS_SHA256. Refusing unverified download."
    command -v curl >/dev/null || die "curl required."
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    ARCHIVE="$TMP/models.tarball"
    step "Downloading $URL"
    curl -fL --retry 3 --progress-bar -o "$ARCHIVE" "$URL"
    step "Verifying SHA-256"
    echo "${SHA}  ${ARCHIVE}" | sha256sum -c -
    step "Extracting"
    mkdir -p "$TMP/extracted"
    case "$URL" in
      *.tar.gz|*.tgz|*.tar) tar -xf "$ARCHIVE" -C "$TMP/extracted" ;;
      *.tar.zst|*.zst)
        command -v zstd >/dev/null || die "zstd required for .zst archives (bootstrap.sh installs it)."
        tar --zstd -x -f "$ARCHIVE" -C "$TMP/extracted" ;;
      *) die "Unsupported archive type (URL must end .tar.gz/.tgz/.tar/.tar.zst): $URL" ;;
    esac
    # Tolerate one wrapping top-level directory in the archive.
    SRC="$TMP/extracted"
    if [ "$(find "$SRC" -mindepth 1 -maxdepth 1 | wc -l)" = "1" ] && [ -d "$(find "$SRC" -mindepth 1 -maxdepth 1)" ]; then
      CANDIDATE="$(find "$SRC" -mindepth 1 -maxdepth 1)"
      if [ -d "${CANDIDATE}/kokoro-82m" ] || [ -d "${CANDIDATE}/alignment" ]; then
        SRC="$CANDIDATE"
      fi
    fi
    for expected in kokoro-82m alignment pronunciation; do
      [ -e "${SRC}/${expected}" ] || warn "Expected '${expected}/' missing in archive — check the bundle before seeding."
    done
    seed_volume "$SRC"
    ;;
  local)
    SRC="${ARGS[0]:-$ROOT/learnen-ai-engine/models}"
    seed_volume "$SRC"
    ;;
  status)
    if ! docker volume inspect "$VOLUME" >/dev/null 2>&1; then
      echo "Volume $VOLUME does not exist. Provision: bash deploy/models.sh download|local ..."
      exit 0
    fi
    step "Volume $VOLUME"
    docker run --rm -v "${VOLUME}:/dest" "$ALPINE" sh -c 'du -sh /dest; ls -1 /dest'
    ;;
  *) echo "Unknown command: $CMD" >&2; exit 2 ;;
esac
