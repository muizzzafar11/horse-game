#!/usr/bin/env bash
# TRUST NOBODY - one-shot setup for an Ubuntu VM (Oracle Cloud Always Free).
#
# Run on the VM as root from the repository root:
#   sudo bash deploy/oracle/setup.sh
#
# You can also pass values as environment variables to skip the questions:
#   sudo TN_DATABASE_URL='postgresql://...' TN_DOMAIN='1.2.3.4.sslip.io' \
#        TN_PAGES_URL='https://trust-nobody.pages.dev' bash deploy/oracle/setup.sh
#
# The script installs Node.js 22 and Caddy (automatic HTTPS), copies the app to
# /opt/trust-nobody, opens ports 80/443 in the VM firewall, writes
# /etc/trust-nobody.env (mode 600, includes the database URL) and starts two
# systemd services: trust-nobody (game server on 127.0.0.1:8787) and caddy.
#
# You must ALSO allow TCP 80 and 443 in the Oracle VCN Security List.
set -euo pipefail

APP_DIR=/opt/trust-nobody
ENV_FILE=/etc/trust-nobody.env
SERVICE_FILE=/etc/systemd/system/trust-nobody.service
APP_USER=trustnobody

log() { printf '\n==> %s\n' "$1"; }
die() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }

clean() {
  local v="$1" sq="'"
  v="${v//$'\r'/}"
  v="${v//$'\n'/}"
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  v="${v#\"}"; v="${v%\"}"
  v="${v#"$sq"}"; v="${v%"$sq"}"
  printf '%s' "$v"
}

ask() { # ask <prompt> <current value>
  local answer="$2"
  if [ -z "$answer" ]; then read -r -p "$1: " answer; fi
  clean "$answer"
}

[ "$(id -u)" -eq 0 ] || die "Run this script with sudo: sudo bash deploy/oracle/setup.sh"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
if [ ! -f "$REPO_DIR/package.json" ] || [ ! -f "$SCRIPT_DIR/trust-nobody.service" ]; then
  die "Run this script from the repository: deploy/oracle/setup.sh"
fi

DATABASE_URL="$(ask 'Supabase DATABASE_URL (Session pooler connection string)' "${TN_DATABASE_URL:-}")"
DOMAIN="$(ask 'Server hostname (for example 140.238.10.20.sslip.io or game.example.com)' "${TN_DOMAIN:-}")"
PAGES_URL="$(ask 'Game website URL on Cloudflare Pages (for example https://trust-nobody.pages.dev)' "${TN_PAGES_URL:-}")"
ALLOWED_ORIGINS="$(ask 'Browser origins allowed (comma-separated)' "${TN_ALLOWED_ORIGINS:-$PAGES_URL}")"
ALLOWED_ORIGINS="$(printf '%s' "$ALLOWED_ORIGINS" | tr -d ' ')"

[ -n "$DATABASE_URL" ] || die "DATABASE_URL is required"
case "$DATABASE_URL" in postgres://*|postgresql://*) ;; *) die "DATABASE_URL must start with postgresql://" ;; esac
case "$DATABASE_URL" in *[[:space:]]*) die "DATABASE_URL must not contain spaces" ;; esac
[ -n "$DOMAIN" ] || die "A hostname is required"
case "$DOMAIN" in http://*|https://*|*/*|*" "*|*"|"*) die "Give only the hostname, for example 140.238.10.20.sslip.io" ;; esac
case "$PAGES_URL" in http://*|https://*) PAGES_URL="${PAGES_URL%/}" ;; *) die "The website URL must start with https://" ;; esac

log "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl gnupg git rsync build-essential python3

log "Installing Node.js 22"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
echo "Node.js $(node -v)"

log "Opening ports 80 and 443 in the VM firewall"
# Oracle's Ubuntu images ship with iptables rules that block web ports.
if command -v iptables >/dev/null 2>&1; then
  for PORT in 80 443; do
    iptables -C INPUT -p tcp --dport "$PORT" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "$PORT" -j ACCEPT
  done
  if command -v netfilter-persistent >/dev/null 2>&1; then
    netfilter-persistent save >/dev/null 2>&1 || true
  elif [ -d /etc/iptables ]; then
    iptables-save > /etc/iptables/rules.v4 || true
  fi
fi
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
fi
echo "Reminder: also allow TCP 80 and 443 in the Oracle VCN Security List."

log "Copying the app to $APP_DIR"
getent group "$APP_USER" >/dev/null 2>&1 || groupadd --system "$APP_USER"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/trust-nobody --shell /usr/sbin/nologin --gid "$APP_USER" "$APP_USER"
mkdir -p "$APP_DIR"
if [ "$REPO_DIR" != "$APP_DIR" ]; then
  rsync -a --delete \
    --exclude node_modules --exclude .git --exclude data --exclude dist \
    --exclude .env --exclude .freebuff --exclude .cloud-attachments \
    "$REPO_DIR"/ "$APP_DIR"/
fi
cd "$APP_DIR"

log "Installing dependencies and building the page"
npm ci --include=dev --no-audit --no-fund
npm run build --silent

log "Writing $ENV_FILE"
(
  umask 077
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
GAME_HOST=127.0.0.1
GAME_PORT=8787
PUBLIC_URL=${PAGES_URL}
ALLOWED_ORIGINS=${ALLOWED_ORIGINS}
DATABASE_URL=${DATABASE_URL}
DATABASE_SSL=auto
ANALYTICS_ENABLED=true
EOF
)
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

log "Installing Caddy (automatic HTTPS)"
if ! command -v caddy >/dev/null 2>&1; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi
sed "s|__DOMAIN__|${DOMAIN}|g" "$SCRIPT_DIR/Caddyfile" > /etc/caddy/Caddyfile

log "Starting the services"
sed "s|^WorkingDirectory=/opt/trust-nobody/current$|WorkingDirectory=${APP_DIR}|" "$SCRIPT_DIR/trust-nobody.service" > "$SERVICE_FILE"
systemctl daemon-reload
systemctl enable caddy >/dev/null
systemctl enable trust-nobody >/dev/null
systemctl restart trust-nobody
systemctl restart caddy

log "Waiting for the game server"
ready=0
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8787/api/health >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "The game server did not answer. Last log lines:"
  journalctl -u trust-nobody -n 30 --no-pager || true
  die "Fix the error above (usually DATABASE_URL), then run: sudo systemctl restart trust-nobody"
fi
echo "Game server is healthy on 127.0.0.1:8787"

log "Waiting for HTTPS on https://${DOMAIN}"
https_ready=0
for _ in $(seq 1 30); do
  if curl -fsS "https://${DOMAIN}/api/health" >/dev/null 2>&1; then https_ready=1; break; fi
  sleep 2
done
if [ "$https_ready" -eq 1 ]; then
  echo "HTTPS is ready: https://${DOMAIN}/api/health"
else
  echo "The server is up, but HTTPS is not ready yet. Check:"
  echo "  1. The Oracle VCN Security List allows TCP 80 and 443 from 0.0.0.0/0"
  echo "  2. DNS for ${DOMAIN} points to this VM"
  echo "  3. journalctl -u caddy -n 30 --no-pager"
fi

cat <<EOF

Done.

Game server URL : https://${DOMAIN}
Website URL     : ${PAGES_URL}
Logs            : journalctl -u trust-nobody -f
Files           : ${APP_DIR} (code), ${ENV_FILE} (settings and secrets)

Next: in Cloudflare Pages set the build variable
  VITE_SERVER_URL = https://${DOMAIN}
and deploy the site. If the Pages URL is not ${PAGES_URL}, run:
  sudo sed -i 's#^PUBLIC_URL=.*#PUBLIC_URL=https://YOUR-PAGES-URL#; s#^ALLOWED_ORIGINS=.*#ALLOWED_ORIGINS=https://YOUR-PAGES-URL#' ${ENV_FILE}
  sudo systemctl restart trust-nobody
EOF
