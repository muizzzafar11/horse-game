#!/usr/bin/env bash
# TRUST NOBODY - hardened setup for Oracle Linux 9 (Oracle Cloud Always Free AMD).
#
# Run on the VM as root from the repository root:
#   sudo bash deploy/oracle/setup-ol9.sh
#
# Optional values (environment variables) skip the corresponding questions:
#   TN_DATABASE_URL      Supabase Session pooler URL (asked with hidden input if missing)
#   TN_DATABASE_CA_FILE  path to the Supabase CA certificate (prod-ca-2021.crt)
#   TN_PAGES_URL         Cloudflare Pages website URL, for example https://trust-nobody.pages.dev
#   TN_ALLOWED_ORIGINS   comma-separated browser origins (default: the Pages URL)
#   TN_DOMAIN            game server hostname (default: detected from the existing Caddyfile)
#   TN_ROOM_MAX          maximum rooms in memory (default: 50)
#   TN_DATABASE_SSL      verify (default) or require (encrypted, unverified)
#
# What it does:
#   - keeps SELinux enforcing and firewalld running (never disables them)
#   - installs missing tools and Node.js 22 with dnf only when needed
#   - copies the app to /opt/trust-nobody when run from another directory
#   - keeps source code owned by the deployment account (for example opc) and
#     read-only for the trustnobody service account
#   - installs production dependencies with npm ci --omit=dev as the deployment
#     user (never as root), retrying with C/C++ build tools only if native
#     better-sqlite3 compilation is needed
#   - writes /etc/trust-nobody.env (root:root, mode 600) with verified TLS
#   - installs a hardened systemd unit and memory/CPU drop-in tuned for a 1 GB VM
#   - backs up, validates and only then replaces Caddy or systemd files
#   - checks the local backend, public HTTPS endpoint, CORS and secret exposure
#
# It does NOT: disable SELinux, disable firewalld, open SSH, open port 8787,
# run npm as root, run destructive database commands, or overwrite a working
# Caddy configuration for the same domain.
set -Eeuo pipefail
umask 022

APP_DIR="${TN_APP_DIR:-/opt/trust-nobody}"
ENV_FILE="${TN_ENV_FILE:-/etc/trust-nobody.env}"
CA_FILE="${TN_CA_FILE:-/etc/trust-nobody-ca.crt}"
SERVICE="trust-nobody"
SERVICE_FILE="/etc/systemd/system/${SERVICE}.service"
DROPIN_DIR="/etc/systemd/system/${SERVICE}.service.d"
DROPIN_FILE="${DROPIN_DIR}/10-limits.conf"
CADDYFILE="/etc/caddy/Caddyfile"
BACKUP_ROOT="/var/backups/trust-nobody"
DEPS_STAMP="/var/lib/trust-nobody/deps.sha256"
GAME_PORT=8787
GAME_HOST=127.0.0.1
DEPLOY_USER="${TN_DEPLOY_USER:-}"

log() { printf '\n==> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run this script with sudo: sudo bash deploy/oracle/setup-ol9.sh"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
[ -f "$REPO_DIR/package.json" ] && [ -f "$SCRIPT_DIR/trust-nobody.service" ] && [ -f "$SCRIPT_DIR/Caddyfile" ] \
  || die "Run this script from the Trust Nobody repository: deploy/oracle/setup-ol9.sh"

[ -r /etc/os-release ] || die "/etc/os-release not found"
# shellcheck disable=SC1091
. /etc/os-release
if [ "${ID:-}" != "ol" ] || { [ "${VERSION_ID:-}" != "9" ] && [[ "${VERSION_ID:-}" != 9.* ]]; }; then
  [ "${TN_FORCE_OS:-0}" = "1" ] || die "This script is for Oracle Linux 9 (found ${PRETTY_NAME:-unknown}). Use deploy/oracle/setup.sh on Ubuntu."
fi
command -v dnf >/dev/null 2>&1 || die "dnf not found. This script is for Oracle Linux 9."

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT
exec 9>/run/lock/trust-nobody-deploy.lock || die "Cannot open the deployment lock file."
flock -n 9 || die "Another setup or update is running."

# ---------- helpers ----------
trim() {
  local v="$1"
  v="${v//$'\r'/}"
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  printf '%s' "$v"
}

env_get() {
  local key="$1" file="$2" line=""
  [ -f "$file" ] || return 0
  line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  printf '%s' "${line#*=}"
}

BACKUP_DIR=""
backup_file() {
  local src="$1" name="$2"
  [ -e "$src" ] || return 0
  if [ -z "$BACKUP_DIR" ]; then
    BACKUP_DIR="${BACKUP_ROOT}/setup-$(date -u +%Y%m%dT%H%M%SZ)"
    install -d -m 700 -o root -g root "$BACKUP_ROOT" "$BACKUP_DIR"
  fi
  cp -a "$src" "${BACKUP_DIR}/${name}"
  log "Backup saved: ${BACKUP_DIR}/${name}"
}

ask_default() {
  local prompt="$1" def="$2" ans=""
  if [ -t 0 ]; then
    if [ -n "$def" ]; then read -r -p "${prompt} [${def}]: " ans; else read -r -p "${prompt}: " ans; fi
    [ -n "$ans" ] || ans="$def"
  else
    ans="$def"
  fi
  printf '%s' "$ans"
}

detect_caddy_domain() {
  [ -f "$1" ] || return 1
  awk '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*$/ { next }
    in_global == 1 { if ($0 ~ /^[[:space:]]*\}/) in_global = 0; next }
    /^[[:space:]]*\{/ { in_global = 1; next }
    /^[[:space:]]/ { next }
    {
      line = $0
      sub(/[[:space:]]*\{.*/, "", line)
      gsub(/[[:space:]]+$/, "", line)
      if (line ~ /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/) { print line; exit }
    }
  ' "$1"
}

as_deploy() {
  runuser -u "$DEPLOY_USER" -- env HOME="$DEPLOY_HOME" PATH="/usr/local/bin:/usr/bin:/usr/sbin:/bin" USER="$DEPLOY_USER" LOGNAME="$DEPLOY_USER" "$@"
}

wait_for_local_health() {
  for _ in $(seq 1 45); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${GAME_PORT}/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

wait_for_https_health() {
  for _ in $(seq 1 20); do
    if curl -fsS --max-time 6 "https://${DOMAIN}/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

install_build_tools_if_missing() {
  local missing=() spec c pkg
  for spec in "gcc:gcc" "g++:gcc-c++" "make:make" "python3:python3"; do
    c="${spec%%:*}"
    pkg="${spec#*:}"
    command -v "$c" >/dev/null 2>&1 || missing+=("$pkg")
  done
  [ "${#missing[@]}" -gt 0 ] || return 1
  log "Installing native build tools for better-sqlite3: ${missing[*]}"
  dnf install -y "${missing[@]}"
  return 0
}

deps_stamp_value() {
  sha256sum "$APP_DIR/package.json" "$APP_DIR/package-lock.json" | sha256sum | awk '{print $1}'
}

# ---------- inputs (existing values are reused on rerun) ----------
EXISTING_DB_URL="$(env_get DATABASE_URL "$ENV_FILE")"
EXISTING_PUBLIC_URL="$(env_get PUBLIC_URL "$ENV_FILE")"
EXISTING_ORIGINS="$(env_get ALLOWED_ORIGINS "$ENV_FILE")"
EXISTING_ROOM_MAX="$(env_get ROOM_MAX "$ENV_FILE")"
EXISTING_SSL="$(env_get DATABASE_SSL "$ENV_FILE")"
EXISTING_SSL_CA="$(env_get DATABASE_SSL_CA "$ENV_FILE")"
EXISTING_DOMAIN="$(detect_caddy_domain "$CADDYFILE" || true)"

DATABASE_URL="${TN_DATABASE_URL:-$EXISTING_DB_URL}"
DATABASE_URL="$(trim "$DATABASE_URL")"
if [ -z "$DATABASE_URL" ]; then
  [ -t 0 ] || die "DATABASE_URL is not set. Export TN_DATABASE_URL or run this script interactively."
  printf 'Supabase Session pooler DATABASE_URL (input hidden): '
  IFS= read -rs DATABASE_URL || true
  printf '\n'
  DATABASE_URL="$(trim "$DATABASE_URL")"
fi
[ -n "$DATABASE_URL" ] || die "DATABASE_URL is required."
case "$DATABASE_URL" in
  postgres://*|postgresql://*) ;;
  *) die "DATABASE_URL must start with postgresql:// or postgres://." ;;
esac
case "$DATABASE_URL" in
  *[[:space:]]*) die "DATABASE_URL must not contain spaces or newlines." ;;
esac

DB_HOST=""
if [[ "$DATABASE_URL" =~ ^postgres(ql)?://([^@/]*@)?([^/:?]+) ]]; then
  DB_HOST="${BASH_REMATCH[3],,}"
fi
case "$DB_HOST" in
  db.*.supabase.co) warn "Supabase direct hosts are IPv6-only for new projects. Use the Session pooler host (*.pooler.supabase.com:5432)." ;;
esac
case "$DATABASE_URL" in
  *pooler.supabase.com:6543*) warn "Port 6543 is the transaction pooler. The Session pooler (port 5432) is recommended." ;;
esac

DOMAIN="${TN_DOMAIN:-}"
if [ -z "$DOMAIN" ]; then
  DOMAIN="$(ask_default 'Game server hostname (for example trust-nobody-api.duckdns.org)' "$EXISTING_DOMAIN")"
fi
DOMAIN="$(trim "$DOMAIN")"
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Invalid hostname: ${DOMAIN:-empty}. Give only the hostname, without https:// or a path."
[[ "$DOMAIN" != *..* ]] || die "Invalid hostname: ${DOMAIN}"

PAGES_URL="${TN_PAGES_URL:-}"
if [ -z "$PAGES_URL" ]; then
  PAGES_DEFAULT="$EXISTING_PUBLIC_URL"
  case "$PAGES_DEFAULT" in https://*) ;; *) PAGES_DEFAULT="" ;; esac
  PAGES_URL="$(ask_default 'Cloudflare Pages website URL (https://...)' "$PAGES_DEFAULT")"
fi
PAGES_URL="$(trim "$PAGES_URL")"
PAGES_URL="${PAGES_URL%/}"
case "$PAGES_URL" in https://*) ;; *) die "The website URL must start with https://." ;; esac
[[ "$PAGES_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "Give only the website origin, for example https://trust-nobody.pages.dev"

ALLOWED_ORIGINS="${TN_ALLOWED_ORIGINS:-}"
if [ -z "$ALLOWED_ORIGINS" ]; then
  if [ -n "$EXISTING_ORIGINS" ] && [ "$EXISTING_ORIGINS" != "*" ]; then
    ALLOWED_ORIGINS="$EXISTING_ORIGINS"
  else
    ALLOWED_ORIGINS="$PAGES_URL"
  fi
fi
ALLOWED_ORIGINS="$(trim "$ALLOWED_ORIGINS")"
[ "$ALLOWED_ORIGINS" != "*" ] || die "ALLOWED_ORIGINS must list your real website origins, not *."
NORMALIZED_ORIGINS=""
HAS_PAGES_ORIGIN=0
IFS=',' read -r -a RAW_ORIGINS <<< "$ALLOWED_ORIGINS"
for origin in "${RAW_ORIGINS[@]}"; do
  origin="$(trim "$origin")"
  [ -n "$origin" ] || continue
  origin="${origin%/}"
  case "$origin" in https://*) ;; *) die "Each allowed origin must start with https:// (found: ${origin})." ;; esac
  [[ "$origin" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "Invalid allowed origin: ${origin}"
  [ "$origin" = "$PAGES_URL" ] && HAS_PAGES_ORIGIN=1
  case ",${NORMALIZED_ORIGINS}," in
    *",${origin},"*) ;;
    *) if [ -n "$NORMALIZED_ORIGINS" ]; then NORMALIZED_ORIGINS="${NORMALIZED_ORIGINS},${origin}"; else NORMALIZED_ORIGINS="$origin"; fi ;;
  esac
done
if [ "$HAS_PAGES_ORIGIN" -eq 0 ]; then
  if [ -n "$NORMALIZED_ORIGINS" ]; then NORMALIZED_ORIGINS="${NORMALIZED_ORIGINS},${PAGES_URL}"; else NORMALIZED_ORIGINS="$PAGES_URL"; fi
fi
ALLOWED_ORIGINS="$NORMALIZED_ORIGINS"

ROOM_MAX="${TN_ROOM_MAX:-${EXISTING_ROOM_MAX:-50}}"
[[ "$ROOM_MAX" =~ ^[1-9][0-9]*$ ]] || die "ROOM_MAX must be a positive integer."
[ "$ROOM_MAX" -le 1000 ] || die "ROOM_MAX is too large for a 1 GB host (maximum 1000)."

DEFAULT_SSL="verify"
[ "$EXISTING_SSL" = "require" ] && DEFAULT_SSL="require"
SSL_MODE="${TN_DATABASE_SSL:-$DEFAULT_SSL}"
case "$SSL_MODE" in
  verify|verify-full|verify-ca) SSL_MODE="verify" ;;
  require) ;;
  *) die "Production setup requires DATABASE_SSL=verify (recommended) or require. auto and disable are not allowed in production." ;;
esac

SSL_CA_PATH=""
if [ "$SSL_MODE" = "verify" ]; then
  CA_SOURCE=""
  if [ -n "${TN_DATABASE_CA_FILE:-}" ]; then
    CA_SOURCE="$TN_DATABASE_CA_FILE"
  elif [ -f "$CA_FILE" ]; then
    CA_SOURCE="$CA_FILE"
  elif [ -n "$EXISTING_SSL_CA" ] && [ -f "$EXISTING_SSL_CA" ]; then
    CA_SOURCE="$EXISTING_SSL_CA"
  elif [ -t 0 ] && [[ "$DB_HOST" == *supabase.com || "$DB_HOST" == *supabase.co ]]; then
    CA_SOURCE="$(ask_default 'Path to the Supabase CA certificate file (Dashboard -> Database Settings -> SSL Configuration -> Download certificate)' '')"
  fi
  if [ -n "$CA_SOURCE" ]; then
    [ -f "$CA_SOURCE" ] || die "CA certificate file not found: $CA_SOURCE"
    grep -q -- '-----BEGIN CERTIFICATE-----' "$CA_SOURCE" || die "CA file is not a PEM certificate: $CA_SOURCE"
    if [ "$(cd "$(dirname "$CA_SOURCE")" && pwd -P)/$(basename "$CA_SOURCE")" != "$CA_FILE" ]; then
      if [ -f "$CA_FILE" ] && ! cmp -s "$CA_SOURCE" "$CA_FILE"; then
        backup_file "$CA_FILE" "trust-nobody-ca.crt"
      fi
      install -m 644 -o root -g root "$CA_SOURCE" "$CA_FILE"
    fi
    chown root:root "$CA_FILE"
    chmod 644 "$CA_FILE"
    SSL_CA_PATH="$CA_FILE"
  elif [[ "$DB_HOST" == *supabase.com || "$DB_HOST" == *supabase.co ]]; then
    die "Supabase uses a private CA. Download the certificate (Dashboard -> Database Settings -> SSL Configuration -> Download certificate), copy it to ${CA_FILE} (or set TN_DATABASE_CA_FILE=/path/prod-ca-2021.crt), then run this script again. Use DATABASE_SSL=require only if you accept encrypted but unverified TLS."
  fi
else
  warn "DATABASE_SSL=require encrypts the connection but does NOT verify the database certificate."
fi

# ---------- packages and Node.js ----------
MISSING_PKGS=()
for cmd in git rsync curl; do
  command -v "$cmd" >/dev/null 2>&1 || MISSING_PKGS+=("$cmd")
done
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  log "Installing missing packages with dnf: ${MISSING_PKGS[*]}"
  dnf install -y "${MISSING_PKGS[@]}"
else
  log "Required tools already installed: git, rsync, curl"
fi

NODE_BIN=""
if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$NODE_MAJOR" -ge 20 ]; then
    NODE_BIN="$(command -v node)"
    log "Node.js $(node -v) and npm $(npm -v) already installed"
  fi
fi
if [ -z "$NODE_BIN" ]; then
  log "Installing Node.js 22 from NodeSource"
  curl -fsSL https://rpm.nodesource.com/setup_22.x -o "$TMP_DIR/nodesource_setup.sh" || die "Cannot download the NodeSource setup script."
  bash "$TMP_DIR/nodesource_setup.sh"
  dnf install -y nodejs
  NODE_BIN="$(command -v node)" || die "Node.js installation failed."
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$NODE_MAJOR" -ge 22 ] || die "Node.js 22 or newer is required (found $(node -v))."
fi
[ -x "$NODE_BIN" ] || die "Node.js binary not found."
log "Using Node.js $(node -v) at $NODE_BIN"

# ---------- service account and deployment account ----------
NOLOGIN="$(command -v nologin || echo /sbin/nologin)"
if id -u trustnobody >/dev/null 2>&1; then
  CURRENT_SHELL="$(getent passwd trustnobody | cut -d: -f7)"
  case "$CURRENT_SHELL" in
    *nologin|/bin/false) ;;
    *) log "Setting trustnobody login shell to $NOLOGIN"; usermod -s "$NOLOGIN" trustnobody ;;
  esac
  getent group trustnobody >/dev/null 2>&1 || groupadd --system trustnobody
  PW_STATE="$(passwd -S trustnobody 2>/dev/null | awk '{print $2}' || true)"
  case "$PW_STATE" in LK|NP) ;; *) passwd -l trustnobody >/dev/null 2>&1 || true ;; esac
else
  log "Creating system account trustnobody (no interactive shell, no home)"
  useradd --system --no-create-home --home-dir /var/lib/trust-nobody --shell "$NOLOGIN" --user-group trustnobody
fi

if [ -z "${DEPLOY_USER:-}" ] && [ -d "$APP_DIR" ]; then
  DEPLOY_USER="$(stat -c '%U' "$APP_DIR")"
fi
if [ -z "${DEPLOY_USER:-}" ] || [ "$DEPLOY_USER" = "root" ]; then
  if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
    DEPLOY_USER="$SUDO_USER"
  else
    die "Set TN_DEPLOY_USER to the non-root account that owns $APP_DIR (for example opc)."
  fi
fi
id -u "$DEPLOY_USER" >/dev/null 2>&1 || die "Deployment user '${DEPLOY_USER}' does not exist."
[ "$DEPLOY_USER" != "trustnobody" ] || die "The deployment user must not be trustnobody."
DEPLOY_GROUP="$(id -gn "$DEPLOY_USER")"
DEPLOY_HOME="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
[ -n "$DEPLOY_HOME" ] || DEPLOY_HOME="/home/${DEPLOY_USER}"
log "Deployment account: ${DEPLOY_USER}:${DEPLOY_GROUP}; runtime account: trustnobody"

# ---------- application files ----------
if [ -d "$APP_DIR" ] && [ "$(cd "$APP_DIR" && pwd -P)" = "$(cd "$REPO_DIR" && pwd -P)" ]; then
  log "Repository is already at $APP_DIR"
else
  log "Copying application files to $APP_DIR"
  install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" "$APP_DIR"
  rsync -a --delete --chown="${DEPLOY_USER}:${DEPLOY_GROUP}" \
    --exclude node_modules --exclude .git --exclude data --exclude dist --exclude .env \
    --exclude .freebuff --exclude .cloud-attachments --exclude '*.db' --exclude '*.db-*' \
    "$REPO_DIR"/ "$APP_DIR"/
fi
[ -f "$APP_DIR/package.json" ] && [ -f "$APP_DIR/package-lock.json" ] || die "package.json or package-lock.json is missing in $APP_DIR."

log "Setting source ownership (${DEPLOY_USER}) and read-only permissions for trustnobody"
chown -R "$DEPLOY_USER:$DEPLOY_GROUP" "$APP_DIR"
chmod -R u+rwX,go+rX,go-w "$APP_DIR"
if [ -e "$APP_DIR/.env" ]; then
  chmod 600 "$APP_DIR/.env"
  warn "$APP_DIR/.env exists. Keep production secrets in $ENV_FILE, not in the application directory."
fi
if find "$APP_DIR" -xdev -type f -name '*.db' -print -quit | grep -q .; then
  warn "SQLite database file(s) found in $APP_DIR. Production uses PostgreSQL; do not serve or commit database files."
fi
cd "$APP_DIR" || die "Cannot enter $APP_DIR"

# ---------- dependencies (never as root) ----------
if ! PKG_JSON="$APP_DIR/package.json" node -e "const p=require(process.env.PKG_JSON); process.exit(p.dependencies && p.dependencies.tsx ? 0 : 1)"; then
  die "package.json must list tsx in dependencies: the service starts with 'node --import tsx' and npm ci --omit=dev must install it."
fi

NEED_RESTART=0
ENV_CHANGED=0
UNIT_CHANGED=0
DROPIN_CHANGED=0
DEPS_CHANGED=0

DEP_STAMP_NOW="$(deps_stamp_value)"
if [ ! -f "$DEPS_STAMP" ] || [ "$(cat "$DEPS_STAMP" 2>/dev/null || true)" != "$DEP_STAMP_NOW" ] \
   || [ ! -d "$APP_DIR/node_modules/tsx" ] || [ ! -f "$APP_DIR/node_modules/.package-lock.json" ]; then
  log "Installing production dependencies as ${DEPLOY_USER}: npm ci --omit=dev"
  DEPS_OK=0
  RETRIED=0
  while [ "$DEPS_OK" -eq 0 ]; do
    if as_deploy env NODE_OPTIONS="--max-old-space-size=512" NPM_CONFIG_UPDATE_NOTIFIER=false \
         npm ci --omit=dev --no-audit --no-fund --prefer-offline; then
      DEPS_OK=1
      break
    fi
    if [ "$RETRIED" -eq 0 ] && install_build_tools_if_missing; then
      RETRIED=1
      continue
    fi
    die "npm ci failed. Check the output above, network access and the Node.js version."
  done
  [ -d "$APP_DIR/node_modules/tsx" ] || die "tsx is missing after npm ci --omit=dev."
  as_deploy env NODE_OPTIONS="--max-old-space-size=256" node --import tsx -e "console.log('tsx runtime OK')" >/dev/null \
    || die "Node.js could not load tsx. Check the npm ci output."
  install -d -m 755 -o root -g root "$(dirname "$DEPS_STAMP")"
  printf '%s\n' "$DEP_STAMP_NOW" > "$TMP_DIR/deps.sha256"
  install -m 644 -o root -g root "$TMP_DIR/deps.sha256" "$DEPS_STAMP"
  DEPS_CHANGED=1
else
  log "Dependencies are unchanged (lockfile stamp matches); skipping npm ci"
fi

# The static website is built by Cloudflare Pages. Do not run vite build on the
# 1 GB VM: it needs devDependencies and extra memory and the server does not
# serve the client in this split hosting setup.

# ---------- environment file ----------
{
  printf 'NODE_ENV=production\n'
  printf 'GAME_HOST=%s\n' "$GAME_HOST"
  printf 'GAME_PORT=%s\n' "$GAME_PORT"
  printf 'PUBLIC_URL=%s\n' "$PAGES_URL"
  printf 'ALLOWED_ORIGINS=%s\n' "$ALLOWED_ORIGINS"
  printf 'DATABASE_URL=%s\n' "$DATABASE_URL"
  printf 'DATABASE_SSL=%s\n' "$SSL_MODE"
  if [ -n "$SSL_CA_PATH" ]; then printf 'DATABASE_SSL_CA=%s\n' "$SSL_CA_PATH"; fi
  printf 'ANALYTICS_ENABLED=true\n'
  printf 'ROOM_MAX=%s\n' "$ROOM_MAX"
  printf 'FAST_MATCHES=false\n'
} > "$TMP_DIR/trust-nobody.env"
chmod 600 "$TMP_DIR/trust-nobody.env"

if [ -f "$ENV_FILE" ] && cmp -s "$TMP_DIR/trust-nobody.env" "$ENV_FILE" && [ "$(stat -c '%a %U %G' "$ENV_FILE")" = "600 root root" ]; then
  log "Environment file unchanged: $ENV_FILE"
else
  backup_file "$ENV_FILE" "trust-nobody.env"
  install -m 600 -o root -g root "$TMP_DIR/trust-nobody.env" "$ENV_FILE"
  ENV_CHANGED=1
  log "Environment file written: $ENV_FILE (root:root, mode 600)"
fi
[ "$(stat -c '%a %U %G' "$ENV_FILE")" = "600 root root" ] || die "$ENV_FILE must be owned by root:root with mode 600 (is: $(stat -c '%a %U %G' "$ENV_FILE"))."

# ---------- systemd unit and resource limits ----------
sed "s|^ExecStart=/usr/bin/node |ExecStart=${NODE_BIN} |" "$SCRIPT_DIR/trust-nobody.service" > "$TMP_DIR/trust-nobody.service"
grep -q "^ExecStart=${NODE_BIN} " "$TMP_DIR/trust-nobody.service" || die "Could not render the systemd unit ExecStart line."

MEM_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
MEM_MB="$(( ${MEM_KB:-0} / 1024 ))"
[ "$MEM_MB" -ge 256 ] || MEM_MB=1024
MEM_HIGH="$(( MEM_MB * 50 / 100 ))"
MEM_MAX="$(( MEM_MB * 70 / 100 ))"
[ "$MEM_HIGH" -ge 256 ] || MEM_HIGH=256
[ "$MEM_MAX" -ge 512 ] || MEM_MAX=512
[ "$MEM_MAX" -gt "$MEM_HIGH" ] || MEM_MAX="$(( MEM_HIGH + 128 ))"
cat > "$TMP_DIR/10-limits.conf" <<EOF
[Service]
# Limits for a ${MEM_MB} MiB RAM host. Raise them if you increase ROOM_MAX a lot.
MemoryHigh=${MEM_HIGH}M
MemoryMax=${MEM_MAX}M
MemorySwapMax=1536M
CPUQuota=150%
EOF

UNIT_EXISTED=0
DROPIN_EXISTED=0
[ -f "$SERVICE_FILE" ] && UNIT_EXISTED=1
[ -f "$DROPIN_FILE" ] && DROPIN_EXISTED=1

if [ "$UNIT_EXISTED" -eq 0 ] || ! cmp -s "$TMP_DIR/trust-nobody.service" "$SERVICE_FILE"; then
  backup_file "$SERVICE_FILE" "trust-nobody.service"
  install -m 644 -o root -g root "$TMP_DIR/trust-nobody.service" "$SERVICE_FILE"
  UNIT_CHANGED=1
  log "Installed systemd unit: $SERVICE_FILE"
else
  log "Systemd unit unchanged: $SERVICE_FILE"
fi

if [ ! -f "$DROPIN_FILE" ] || ! cmp -s "$TMP_DIR/10-limits.conf" "$DROPIN_FILE"; then
  backup_file "$DROPIN_FILE" "10-limits.conf"
  install -d -m 755 -o root -g root "$DROPIN_DIR"
  install -m 644 -o root -g root "$TMP_DIR/10-limits.conf" "$DROPIN_FILE"
  DROPIN_CHANGED=1
  log "Installed resource limits: MemoryHigh=${MEM_HIGH}M MemoryMax=${MEM_MAX}M MemorySwapMax=1536M CPUQuota=150%"
else
  log "Resource limits unchanged: $DROPIN_FILE"
fi

if [ "$UNIT_CHANGED" -eq 1 ] || [ "$DROPIN_CHANGED" -eq 1 ]; then
  if command -v systemd-analyze >/dev/null 2>&1; then
    if ! systemd-analyze verify "$SERVICE_FILE" > "$TMP_DIR/verify.out" 2>&1; then
      cat "$TMP_DIR/verify.out" >&2
      if [ "$UNIT_CHANGED" -eq 1 ]; then
        if [ "$UNIT_EXISTED" -eq 1 ] && [ -f "${BACKUP_DIR}/trust-nobody.service" ]; then
          cp -a "${BACKUP_DIR}/trust-nobody.service" "$SERVICE_FILE"
        else
          rm -f "$SERVICE_FILE"
        fi
      fi
      if [ "$DROPIN_CHANGED" -eq 1 ]; then
        if [ "$DROPIN_EXISTED" -eq 1 ] && [ -f "${BACKUP_DIR}/10-limits.conf" ]; then
          cp -a "${BACKUP_DIR}/10-limits.conf" "$DROPIN_FILE"
        else
          rm -f "$DROPIN_FILE"
        fi
      fi
      die "systemd unit validation failed; previous systemd files restored."
    fi
    [ -s "$TMP_DIR/verify.out" ] && cat "$TMP_DIR/verify.out" >&2
  else
    warn "systemd-analyze not found; skipping unit verification."
  fi
  systemctl daemon-reload
fi

# ---------- firewall (firewalld only; never disable, never open 8787) ----------
command -v firewall-cmd >/dev/null 2>&1 || die "firewall-cmd not found. Install firewalld; this script will not disable the firewall."
systemctl is-active --quiet firewalld || die "firewalld is not running. Start firewalld before running this script. This script will not disable it."
FW_CHANGED=0
for svc in http https; do
  if ! firewall-cmd --permanent --query-service="$svc" >/dev/null 2>&1; then
    firewall-cmd --permanent --add-service="$svc" >/dev/null
    FW_CHANGED=1
  fi
done
if firewall-cmd --permanent --query-port=8787/tcp >/dev/null 2>&1; then
  firewall-cmd --permanent --remove-port=8787/tcp >/dev/null
  FW_CHANGED=1
  warn "Removed the public firewalld rule for 8787/tcp."
fi
if [ "$FW_CHANGED" -eq 1 ]; then firewall-cmd --reload >/dev/null; fi
firewall-cmd --query-service=http >/dev/null 2>&1 || die "firewalld did not enable http."
firewall-cmd --query-service=https >/dev/null 2>&1 || die "firewalld did not enable https."
if firewall-cmd --query-port=8787/tcp >/dev/null 2>&1; then die "Port 8787 is open in firewalld. Close it before continuing."; fi
if firewall-cmd --list-all 2>/dev/null | grep -Eq '(^|[[:space:]])8787(/tcp)?([[:space:]]|$)'; then
  die "Port 8787 is open in the active firewalld zone. Close it before continuing."
fi
firewall-cmd --query-service=ssh >/dev/null 2>&1 || warn "SSH is not listed as an allowed firewalld service; this script will not change SSH rules."
log "firewalld verified: http and https allowed, 8787 not open, SSH rules untouched"

# ---------- Caddy ----------
if ! command -v caddy >/dev/null 2>&1; then
  log "Installing Caddy from the official COPR repository"
  dnf install -y 'dnf-command(copr)'
  dnf copr enable -y @caddy/caddy
  dnf install -y caddy
else
  log "Caddy already installed: $(caddy version 2>/dev/null | head -n 1)"
fi

ensure_selinux_for_caddy() {
  if ! command -v getenforce >/dev/null 2>&1; then
    warn "getenforce not found; cannot check SELinux."
    return 0
  fi
  local mode domain
  mode="$(getenforce)"
  case "$mode" in
    Enforcing) ;;
    *) warn "SELinux mode is ${mode} (expected Enforcing). This script will not change it."; return 0 ;;
  esac
  domain="$(ps -eo label=,comm= | awk '$2=="caddy" {print $1; exit}')"
  case "$domain" in
    httpd_t*)
      if command -v setsebool >/dev/null 2>&1 && command -v getsebool >/dev/null 2>&1; then
        if [ "$(getsebool httpd_can_network_connect 2>/dev/null | awk '{print $NF}')" != "on" ]; then
          log "Enabling SELinux boolean httpd_can_network_connect (Caddy runs as httpd_t)"
          setsebool -P httpd_can_network_connect on
        fi
      else
        warn "setsebool/getsebool not found; Caddy (httpd_t) may be blocked from connecting to 127.0.0.1:8787."
      fi
      ;;
    *)
      log "SELinux is Enforcing; Caddy domain is ${domain:-unknown}. No SELinux boolean change is needed."
      ;;
  esac
}

CADDY_CHANGED=0
sed "s|__DOMAIN__|${DOMAIN}|g" "$SCRIPT_DIR/Caddyfile" > "$TMP_DIR/Caddyfile"
if ! caddy validate --config "$TMP_DIR/Caddyfile" --adapter caddyfile >/dev/null 2>&1; then
  caddy validate --config "$TMP_DIR/Caddyfile" --adapter caddyfile >&2 || true
  die "The rendered Caddy configuration is invalid."
fi

EXISTING_CADDY_PROXIES=0
if [ -f "$CADDYFILE" ] && grep -Eq '(127\.0\.0\.1|localhost):8787' "$CADDYFILE"; then
  EXISTING_CADDY_PROXIES=1
fi
SITE_COUNT=0
if [ -f "$CADDYFILE" ]; then
  SITE_COUNT="$(grep -Ec '^[^[:space:]#].*\{' "$CADDYFILE" || true)"
fi
KEEP_CADDY=0
if [ "$EXISTING_CADDY_PROXIES" -eq 1 ] && [ -n "$EXISTING_DOMAIN" ] && [ "$EXISTING_DOMAIN" = "$DOMAIN" ]; then
  if caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
    KEEP_CADDY=1
  else
    warn "Existing Caddy configuration failed validation; it will be backed up and replaced."
  fi
fi

if [ "$KEEP_CADDY" -eq 1 ]; then
  log "Existing Caddy configuration for ${DOMAIN} already proxies to 127.0.0.1:8787; keeping it unchanged"
elif [ "$EXISTING_CADDY_PROXIES" -eq 1 ] && [ -n "$EXISTING_DOMAIN" ] && [ "$EXISTING_DOMAIN" != "$DOMAIN" ] && [ "${TN_REPLACE_CADDY:-0}" != "1" ]; then
  die "Caddy already proxies to 127.0.0.1:8787 for '${EXISTING_DOMAIN}', not '${DOMAIN}'. Refusing to overwrite a working configuration. Set TN_REPLACE_CADDY=1 if you really want to replace it."
elif [ -f "$CADDYFILE" ] && [ "${SITE_COUNT:-0}" -gt 1 ] && [ "${TN_REPLACE_CADDY:-0}" != "1" ]; then
  die "Existing ${CADDYFILE} has ${SITE_COUNT} site blocks and does not already proxy ${DOMAIN} to 127.0.0.1:8787. Refusing to overwrite it. Edit it manually or set TN_REPLACE_CADDY=1 to replace it (a backup is taken)."
elif [ -f "$CADDYFILE" ] && cmp -s "$TMP_DIR/Caddyfile" "$CADDYFILE"; then
  log "Caddy configuration unchanged: $CADDYFILE"
else
  backup_file "$CADDYFILE" "Caddyfile"
  install -d -m 755 -o root -g root /etc/caddy
  install -m 644 -o root -g root "$TMP_DIR/Caddyfile" "$CADDYFILE"
  if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
    if [ -n "$BACKUP_DIR" ] && [ -f "$BACKUP_DIR/Caddyfile" ]; then cp -a "$BACKUP_DIR/Caddyfile" "$CADDYFILE"; else rm -f "$CADDYFILE"; fi
    die "Caddy configuration validation failed; the previous configuration was restored."
  fi
  CADDY_CHANGED=1
  log "Installed Caddy configuration: $CADDYFILE"
fi

ensure_selinux_for_caddy

# ---------- start services ----------
systemctl enable "$SERVICE" >/dev/null 2>&1 || true
if [ "$ENV_CHANGED" -eq 1 ] || [ "$UNIT_CHANGED" -eq 1 ] || [ "$DROPIN_CHANGED" -eq 1 ] || [ "$DEPS_CHANGED" -eq 1 ]; then
  NEED_RESTART=1
fi
systemctl is-active --quiet "$SERVICE" || NEED_RESTART=1
if [ "$NEED_RESTART" -eq 1 ]; then
  log "Starting/restarting ${SERVICE}"
  systemctl restart "$SERVICE"
else
  log "${SERVICE} is already running with the current configuration; no restart needed"
fi

if ! wait_for_local_health; then
  echo "--- systemctl status ${SERVICE} ---" >&2
  systemctl status "$SERVICE" --no-pager -l >&2 || true
  echo "--- last log lines ---" >&2
  journalctl -u "$SERVICE" -n 80 --no-pager >&2 || true
  die "The game server did not become healthy on 127.0.0.1:${GAME_PORT}. Fix the error above and rerun the script."
fi
log "Local health check passed: http://127.0.0.1:${GAME_PORT}/api/health"

systemctl enable caddy >/dev/null 2>&1 || true
if [ "$CADDY_CHANGED" -eq 1 ]; then
  if systemctl is-active --quiet caddy; then
    if ! systemctl reload caddy; then
      warn "Caddy reload failed; restoring the previous Caddy configuration"
      if [ -n "$BACKUP_DIR" ] && [ -f "$BACKUP_DIR/Caddyfile" ]; then cp -a "$BACKUP_DIR/Caddyfile" "$CADDYFILE"; else rm -f "$CADDYFILE"; fi
      systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy >/dev/null 2>&1 || true
      journalctl -u caddy -n 40 --no-pager >&2 || true
      die "Caddy reload failed. The previous configuration was restored; inspect caddy logs."
    fi
    log "Caddy reloaded with the new configuration"
  else
    if ! systemctl start caddy; then
      if [ -n "$BACKUP_DIR" ] && [ -f "$BACKUP_DIR/Caddyfile" ]; then cp -a "$BACKUP_DIR/Caddyfile" "$CADDYFILE"; else rm -f "$CADDYFILE"; fi
      journalctl -u caddy -n 40 --no-pager >&2 || true
      die "Caddy failed to start. The previous configuration was restored."
    fi
    log "Caddy started"
  fi
else
  systemctl is-active --quiet caddy || systemctl start caddy || die "Caddy failed to start."
fi
ensure_selinux_for_caddy

# ---------- verification ----------
if ! wait_for_https_health; then
  echo "HTTPS health check failed: https://${DOMAIN}/api/health" >&2
  echo "Check DNS, Oracle VCN Security List (TCP 80/443), firewalld, and Caddy logs." >&2
  journalctl -u caddy -n 40 --no-pager >&2 || true
  die "The public HTTPS endpoint is not healthy."
fi
log "Public HTTPS health check passed: https://${DOMAIN}/api/health"

CORS_HEADERS="$(curl -sS -D - -o /dev/null --max-time 10 -X OPTIONS \
  -H "Origin: ${PAGES_URL}" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: content-type,x-guest-token" \
  "https://${DOMAIN}/api/login" | tr -d '\r' || true)"
printf '%s\n' "$CORS_HEADERS" | grep -Fix "access-control-allow-origin: ${PAGES_URL}" >/dev/null \
  || die "CORS preflight did not allow ${PAGES_URL}. Check ALLOWED_ORIGINS in ${ENV_FILE}."
BAD_HEADERS="$(curl -sS -D - -o /dev/null --max-time 10 -X OPTIONS \
  -H "Origin: https://not-allowed.invalid" -H "Access-Control-Request-Method: POST" \
  "https://${DOMAIN}/api/login" | tr -d '\r' || true)"
if printf '%s\n' "$BAD_HEADERS" | grep -qi '^access-control-allow-origin:'; then
  die "CORS allowed an unknown origin. Check ALLOWED_ORIGINS in ${ENV_FILE}."
fi
log "CORS preflight verified: ${PAGES_URL} allowed, unknown origins rejected"

if command -v ss >/dev/null 2>&1; then
  BIND_OUT="$(ss -ltnH 2>/dev/null | awk -v p=":${GAME_PORT}$" '$4 ~ p {print $4}')"
  if printf '%s\n' "$BIND_OUT" | grep -Eq "(0\.0\.0\.0|\*|\[::\]|:::):${GAME_PORT}"; then
    die "The game server is listening on a public address. Check GAME_HOST in ${ENV_FILE}."
  fi
  if ! printf '%s\n' "$BIND_OUT" | grep -q "127\.0\.0\.1:${GAME_PORT}"; then
    die "The game server is not listening on 127.0.0.1:${GAME_PORT}."
  fi
  log "Bind check passed: ${GAME_HOST}:${GAME_PORT} only"
else
  warn "ss not found; skipping the bind address check."
fi

SECRET_BODY="$TMP_DIR/body.txt"
check_secret_path() {
  local base="$1" path="$2" code
  code="$(curl -sS -o "$SECRET_BODY" -w '%{http_code}' --max-time 8 "${base}${path}" || true)"
  if grep -qE 'DATABASE_URL=|postgres(ql)?://|SQLite format' "$SECRET_BODY" 2>/dev/null; then
    die "Possible secret content was returned by ${base}${path} (HTTP ${code})."
  fi
  if [ "$code" = "200" ]; then
    warn "${base}${path} returned HTTP 200 (SPA fallback HTML, no secret found). Check the response."
  fi
  rm -f "$SECRET_BODY"
}
for SECRET_PATH in "/.env" "/etc/trust-nobody.env" "/data/trust-nobody.db" "/trust-nobody.db" "/.git/config"; do
  check_secret_path "http://127.0.0.1:${GAME_PORT}" "$SECRET_PATH"
done
check_secret_path "https://${DOMAIN}" "/.env"
log "Secret exposure check passed: env/database paths are not served"

[ "$(stat -c '%a %U %G' "$ENV_FILE")" = "600 root root" ] || die "$ENV_FILE must be root:root 600."
if [ -n "$SSL_CA_PATH" ]; then
  [ "$(stat -c '%a %U %G' "$SSL_CA_PATH")" = "644 root root" ] || die "$SSL_CA_PATH must be root:root 644."
fi
SVC_USER="$(systemctl show -p User --value "$SERVICE" 2>/dev/null || true)"
[ "$SVC_USER" = "trustnobody" ] || die "The ${SERVICE} service must run as trustnobody (found: ${SVC_USER:-empty})."
[ "$(stat -c '%U' "$APP_DIR")" = "$DEPLOY_USER" ] || die "$APP_DIR must be owned by ${DEPLOY_USER}."
if find "$APP_DIR" -xdev -perm -o+w -print -quit | grep -q .; then
  die "World-writable files exist in $APP_DIR."
fi
log "Ownership and permissions verified: code=${DEPLOY_USER}, service=trustnobody (read-only)"

if [ "$SSL_MODE" = "verify" ]; then
  if [ -n "$SSL_CA_PATH" ]; then
    TLS_SUMMARY="verified TLS (CA: ${SSL_CA_PATH})"
  else
    TLS_SUMMARY="verified TLS (system CA store)"
  fi
else
  TLS_SUMMARY="encrypted TLS without certificate verification (DATABASE_SSL=require)"
fi

cat <<EOF

Done.

Game server      : https://${DOMAIN}
Website URL      : ${PAGES_URL}
Allowed origins  : ${ALLOWED_ORIGINS}
Backend bind     : ${GAME_HOST}:${GAME_PORT} (loopback only)
Service account  : trustnobody (source owned by ${DEPLOY_USER}, read-only for the service)
Env file         : ${ENV_FILE} (root:root, mode 600)
Database TLS     : ${TLS_SUMMARY}
ROOM_MAX         : ${ROOM_MAX} (initial untested value for the 1 GB host)
Resource limits  : MemoryHigh=${MEM_HIGH}M MemoryMax=${MEM_MAX}M MemorySwapMax=1536M CPUQuota=150%
Logs             : journalctl -u ${SERVICE} -f
Upcoming updates : sudo bash ${APP_DIR}/deploy/oracle/update-ol9.sh
Backups          : ${BACKUP_DIR:-none needed}

Cloudflare Pages settings: build command "npm run build", output directory "dist",
environment variables VITE_SERVER_URL=https://${DOMAIN} and NODE_VERSION=22.
EOF
if [ -n "$BACKUP_DIR" ]; then
  cat <<EOF
Manual rollback files are in ${BACKUP_DIR}. To restore a file:
  sudo cp -a ${BACKUP_DIR}/<file> <destination>
  sudo systemctl daemon-reload && sudo systemctl restart ${SERVICE}
  sudo systemctl reload caddy
EOF
fi
