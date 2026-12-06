#!/usr/bin/env bash
# LearnEN — one-time Ubuntu/Debian VPS bootstrap (run as root via sudo).
#
# Installs: Docker Engine + Compose plugin (official Docker repo, native
# amd64/arm64 packages), fail2ban, unattended-upgrades, ufw rules for
# SSH/80/443, a 4 GiB swap file (safety net for the AI engine, not a substitute
# for enough RAM), journald caps. Idempotent: safe to re-run.
#
# Usage:
#   sudo bash deploy/bootstrap.sh [--install-timers] [--skip-firewall]
#
# --install-timers also installs deploy/systemd/learnen-backup.{service,timer}
# and learnen-prune.{service,timer} (daily backup, weekly image prune).
#
# Notes:
#   * Firewall: ufw on the host AND the Oracle Cloud VCN security list / NSG
#     must both allow 22 (restricted to your IP), 80/tcp, 443/tcp (+443/udp
#     for HTTP/3). VCN rules cannot be set from inside the VM.
#   * Clone the repo to /opt/learnen on the VPS (systemd units assume this;
#     --install-timers rewrites the path to this script's repo root).
set -euo pipefail

SKIP_FIREWALL=0
INSTALL_TIMERS=0
for arg in "$@"; do
  case "$arg" in
    --skip-firewall) SKIP_FIREWALL=1 ;;
    --install-timers) INSTALL_TIMERS=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "Run as root: sudo bash deploy/bootstrap.sh" >&2; exit 1; }
. /etc/os-release
case "${ID:-}" in
  ubuntu|debian) ;;
  *) echo "Unsupported distro '${ID:-unknown}' — this bootstrap targets Ubuntu/Debian." >&2; exit 1 ;;
esac

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  amd64|arm64) echo "==> Architecture: $ARCH" ;;
  *) echo "Unexpected architecture: $ARCH" >&2; exit 1 ;;
esac

step() { printf '\033[36m==> %s\033[0m\n' "$*"; }
export DEBIAN_FRONTEND=noninteractive

step "Installing base packages (curl, fail2ban, unattended-upgrades)"
apt-get update
apt-get install -y ca-certificates curl gnupg jq zstd rsync unattended-upgrades fail2ban ufw

step "Installing Docker Engine + Compose plugin ($ARCH)"
install -m 0755 -d /etc/apt/keyrings
if [ ! -f /etc/apt/keyrings/docker.asc ]; then
  curl -fsSL "https://download.docker.com/linux/${ID}/gpg" -o /etc/apt/keyrings/docker.asc
fi
chmod a+r /etc/apt/keyrings/docker.asc
cat > /etc/apt/sources.list.d/docker.list <<EOF
deb [arch=${ARCH} signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable
EOF
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker

ADMIN_USER="${SUDO_USER:-}"
if [ -n "$ADMIN_USER" ] && [ "$ADMIN_USER" != "root" ]; then
  usermod -aG docker "$ADMIN_USER"
  step "Added $ADMIN_USER to the docker group (log out/in to take effect)"
fi

step "Swap (4 GiB, only if none is active)"
if ! swapon --show | grep -q .; then
  if [ ! -f /swapfile ]; then
    fallocate -l 4G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile || true
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "vm.swappiness=10" > /etc/sysctl.d/99-learnen.conf
  sysctl -w vm.swappiness=10 >/dev/null || true
else
  echo "    swap already active, leaving as is"
fi

step "Automatic security updates + fail2ban"
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 || true
systemctl enable --now unattended-upgrades fail2ban

step "Journal size cap (500 MiB)"
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=500M\n' > /etc/systemd/journald.conf.d/learnen.conf
systemctl restart systemd-journald || true

if [ "$SKIP_FIREWALL" -eq 1 ]; then
  step "Skipping firewall (--skip-firewall)"
else
  step "Firewall (ufw): SSH before enabling, then 80/tcp, 443/tcp, 443/udp"
  # SSH first so enabling the firewall can never lock you out.
  ufw allow OpenSSH
  ufw allow 80/tcp
  ufw allow 443/tcp
  ufw allow 443/udp
  ufw --force enable
  ufw status verbose || true
  echo "    REMEMBER: also allow 22/80/443 in the Oracle Cloud VCN security"
  echo "    list (or NSG) for this instance — ufw alone is not enough."
fi

if [ "$INSTALL_TIMERS" -eq 1 ]; then
  REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  step "Installing systemd backup/prune timers (repo: $REPO_ROOT)"
  for unit in learnen-backup.service learnen-backup.timer learnen-prune.service learnen-prune.timer; do
    sed "s|__LEARNEN_DIR__|${REPO_ROOT}|g" "${REPO_ROOT}/deploy/systemd/${unit}" \
      > "/etc/systemd/system/${unit}"
  done
  systemctl daemon-reload
  systemctl enable --now learnen-backup.timer learnen-prune.timer
fi

step "Done. Next steps"
cat <<EOF
  docker --version && docker compose version
  # Clone (or copy) this repo on the VPS, then:
  #   cp .env.production.example .env   # fill REAL prod secrets/domains
  #   bash deploy/preflight.sh          # must pass before any deploy
  #   bash deploy/models.sh status      # then provision models (see README)
  #   bash deploy/deploy.sh             # first deploy (builds or pulls)
EOF
