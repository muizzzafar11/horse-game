#!/usr/bin/env bash
# TRUST NOBODY - hardened setup for Oracle Linux 9 (Oracle Cloud Always Free AMD).
#
# Run on the VM as root from the repository:
#   sudo bash deploy/oracle/setup-ol9.sh
# For an existing /opt/trust-nobody checkout, run it from that checkout:
#   sudo bash /opt/trust-nobody/deploy/oracle/setup-ol9.sh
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
#   - migrates a legacy /opt/trust-nobody git checkout, including .git and
#     uncommitted changes, into /opt/trust-nobody/repository and keeps a full
#     safety copy under /opt/trust-nobody/shared/legacy-checkout-*
#   - uses versioned, isolated releases in /opt/trust-nobody/releases/<sha>
#     with atomic current/previous symlinks; runtime files are read-only for
#     the trustnobody service account
#   - keeps source code owned by the deployment account (for example opc)
#   - installs production dependencies with npm ci --omit=dev as the deployment
#     user (never as root), retrying with C/C++ build tools only if native
#     better-sqlite3 compilation is needed
#   - writes /etc/trust-nobody.env (root:root, mode 600) with verified TLS and
#     an internal DEPLOY_TOKEN for deployment draining
#   - installs a hardened systemd unit, tuned resource limits, the pull-based
#     auto-deploy service and timer, and a root-controlled config file
#   - backs up, validates and only then replaces Caddy or systemd files
#   - checks the local backend, public HTTPS endpoint, CORS, drain endpoint
#     protection and secret exposure
#
# It does NOT: disable SELinux, disable firewalld, open SSH, open port 8787,
# run npm as root, run destructive database commands, or overwrite a working
# Caddy configuration for the same domain.
set -Eeuo pipefail
umask 022

SCRIPT_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "${TN_SETUP_STABLE:-0}" != "1" ]; then
  # Copy the setup bundle to a temporary directory first. During layout
  # migration the old checkout is moved, and a running script must not depend
  # on files that are being moved.
  STABLE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tn-setup.XXXXXX")"
  cp "$SCRIPT_SRC/setup-ol9.sh" "$STABLE_DIR/setup-ol9.sh"
  cp "$SCRIPT_SRC"/*.sh "$STABLE_DIR"/ 2>/dev/null || true
  cp "$SCRIPT_SRC/trust-nobody.service" "$SCRIPT_SRC/trust-nobody-autodeploy.service" \
     "$SCRIPT_SRC/trust-nobody-autodeploy.timer" "$SCRIPT_SRC/Caddyfile" "$STABLE_DIR"/ 2>/dev/null || true
  set +e
  TN_SETUP_STABLE=1 TN_SETUP_DIR="$STABLE_DIR" bash "$STABLE_DIR/setup-ol9.sh" "$@"
  RC=$?
  set -e
  rm -rf "$STABLE_DIR"
  exit "$RC"
fi

SCRIPT_DIR="${TN_SETUP_DIR:-$SCRIPT_SRC}"
# shellcheck source=deploy/oracle/common-ol9.sh
source "$SCRIPT_DIR/common-ol9.sh"
# shellcheck source=deploy/oracle/migrate-lib.sh
source "$SCRIPT_DIR/migrate-lib.sh"

SERVICE_FILE="${SYSTEMD_DIR}/${SERVICE}.service"
DROPIN_DIR="${SYSTEMD_DIR}/${SERVICE}.service.d"
DROPIN_FILE="${DROPIN_DIR}/10-limits.conf"
AUTO_SERVICE_NAME="trust-nobody-autodeploy.service"
AUTO_TIMER_NAME="trust-nobody-autodeploy.timer"
AUTO_SERVICE_FILE="${SYSTEMD_DIR}/${AUTO_SERVICE_NAME}"
AUTO_TIMER_FILE="${SYSTEMD_DIR}/${AUTO_TIMER_NAME}"
BACKUP_ROOT="/var/backups/trust-nobody"
DEPLOY_USER="${DEPLOY_USER:-${TN_DEPLOY_USER:-}}"
GAME_PORT=8787
GAME_HOST=127.0.0.1
DOMAIN=""

[ "$(id -u)" -eq 0 ] || die "Run this script with sudo: sudo bash deploy/oracle/setup-ol9.sh"
TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; release_lock; }
trap cleanup EXIT
acquire_lock

if [ ! -f "$SCRIPT_DIR/setup-ol9.sh" ] || [ ! -f "$SCRIPT_DIR/trust-nobody.service" ] \
   || [ ! -f "$SCRIPT_DIR/Caddyfile" ] || [ ! -f "$SCRIPT_DIR/common-ol9.sh" ] \
   || [ ! -f "$SCRIPT_DIR/migrate-lib.sh" ] || [ ! -f "$SCRIPT_DIR/trust-nobody-autodeploy.service" ] \
   || [ ! -f "$SCRIPT_DIR/trust-nobody-autodeploy.timer" ]; then
  die "Setup bundle is incomplete (missing setup-ol9.sh, common-ol9.sh, migrate-lib.sh, unit/timer templates or Caddyfile)."
fi

[ -r /etc/os-release ] || die "/etc/os-release not found"
# shellcheck disable=SC1091
. /etc/os-release
if [ "${ID:-}" != "ol" ] || { [ "${VERSION_ID:-}" != "9" ] && [[ "${VERSION_ID:-}" != 9.* ]]; }; then
  [ "${TN_FORCE_OS:-0}" = "1" ] || die "This script is for Oracle Linux 9 (found ${PRETTY_NAME:-unknown}). Use deploy/oracle/setup.sh on Ubuntu."
fi
command -v dnf >/dev/null 2>&1 || die "dnf not found. This script is for Oracle Linux 9."

# ---------- helpers ----------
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

# ---------- inputs (existing values are reused on rerun) ----------
EXISTING_DB_URL="$(env_get DATABASE_URL "$ENV_FILE")"
EXISTING_PUBLIC_URL="$(env_get PUBLIC_URL "$ENV_FILE")"
EXISTING_ORIGINS="$(env_get ALLOWED_ORIGINS "$ENV_FILE")"
EXISTING_ROOM_MAX="$(env_get ROOM_MAX "$ENV_FILE")"
EXISTING_SSL="$(env_get DATABASE_SSL "$ENV_FILE")"
EXISTING_SSL_CA="$(env_get DATABASE_SSL_CA "$ENV_FILE")"
EXISTING_DEPLOY_TOKEN="$(env_get DEPLOY_TOKEN "$ENV_FILE")"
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
for cmd in git rsync curl tar; do
  command -v "$cmd" >/dev/null 2>&1 || MISSING_PKGS+=("$cmd")
done
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  log "Installing missing packages with dnf: ${MISSING_PKGS[*]}"
  dnf install -y "${MISSING_PKGS[@]}"
else
  log "Required tools already installed: git, rsync, curl, tar"
fi

# Native build tools for better-sqlite3 are installed here, once, by the
# trusted setup. Unattended auto-deploy never calls dnf and never installs
# packages from a repository commit.
BUILD_PKGS=()
for spec in "gcc:gcc" "g++:gcc-c++" "make:make" "python3:python3"; do
  cmd="${spec%%:*}"
  pkg="${spec#*:}"
  command -v "$cmd" >/dev/null 2>&1 || BUILD_PKGS+=("$pkg")
done
if [ "${#BUILD_PKGS[@]}" -gt 0 ]; then
  log "Installing native build tools for better-sqlite3: ${BUILD_PKGS[*]}"
  dnf install -y "${BUILD_PKGS[@]}"
else
  log "Native build tools already installed: gcc, g++, make, python3"
fi

NODE_BIN=""
NODE_OK=0
if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
  NODE_OK="$(node -e "const [a,b]=process.versions.node.split('.').map(Number); process.stdout.write((a>22 || (a===22 && b>=12)) ? '1' : '0')" 2>/dev/null || echo 0)"
  if [ "$NODE_OK" = "1" ]; then
    log "Node.js $(node -v) and npm $(npm -v) already installed"
  else
    warn "Existing Node.js $(node -v) is older than 22.12; @fastify/static 11 needs Node.js 22.12 or newer. It will be upgraded."
  fi
fi
if [ "$NODE_OK" != "1" ]; then
  log "Installing Node.js 22 from NodeSource"
  curl -fsSL https://rpm.nodesource.com/setup_22.x -o "$TMP_DIR/nodesource_setup.sh" || die "Cannot download the NodeSource setup script."
  bash "$TMP_DIR/nodesource_setup.sh"
  dnf install -y nodejs
  NODE_BIN="$(command -v node)" || die "Node.js installation failed."
  NODE_OK="$(node -e "const [a,b]=process.versions.node.split('.').map(Number); process.stdout.write((a>22 || (a===22 && b>=12)) ? '1' : '0')")"
  [ "$NODE_OK" = "1" ] || die "Node.js 22.12 or newer is required (found $(node -v))."
fi
[ -x "$NODE_BIN" ] || die "Node.js binary not found."
NODE_CMD="$NODE_BIN"
log "Using Node.js $(node -v) at $NODE_BIN"
if [[ "$(node -v)" != v22.* ]]; then
  warn "Production is validated with Node.js 22.x (this script installs 22.x when missing). Found $(node -v)."
fi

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

if [ -z "${DEPLOY_USER:-}" ]; then
  if [ -d "$REPO_DIR/.git" ]; then
    DEPLOY_USER="$(file_owner "$REPO_DIR")"
  elif [ -d "$APP_ROOT" ]; then
    owner="$(file_owner "$APP_ROOT")"
    [ "$owner" = "root" ] || DEPLOY_USER="$owner"
  fi
fi
if [ -z "${DEPLOY_USER:-}" ] || [ "$DEPLOY_USER" = "root" ]; then
  if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
    DEPLOY_USER="$SUDO_USER"
  else
    die "Set TN_DEPLOY_USER to the non-root account that owns $APP_ROOT (for example opc)."
  fi
fi
id -u "$DEPLOY_USER" >/dev/null 2>&1 || die "Deployment user '${DEPLOY_USER}' does not exist."
[ "$DEPLOY_USER" != "trustnobody" ] || die "The deployment user must not be trustnobody."
DEPLOY_GROUP="$(id -gn "$DEPLOY_USER")"
DEPLOY_HOME="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
[ -n "$DEPLOY_HOME" ] || DEPLOY_HOME="/home/${DEPLOY_USER}"
log "Deployment account: ${DEPLOY_USER}:${DEPLOY_GROUP}; runtime account: trustnobody"

# ---------- layout migration (transactional, resumable; see migrate-lib.sh) ----------
migrate_legacy_layout

# Normalize top-level layout ownership without changing repository contents.
chown root:root "$APP_ROOT" "$RELEASES_DIR" "$SHARED_DIR" "$STATE_DIR" "$(dirname "$LOCK_FILE")" 2>/dev/null || true
chmod 755 "$APP_ROOT" "$RELEASES_DIR" "$SHARED_DIR" "$(dirname "$LOCK_FILE")" 2>/dev/null || true
install -d -m 755 -o root -g root "$(dirname "$LOCK_FILE")"
chown -R "${DEPLOY_USER}:${DEPLOY_GROUP}" "$REPO_DIR"
chmod -R u+rwX,go+rX,go-w "$REPO_DIR"
if [ ! -f "$REPO_DIR/package.json" ] || [ ! -f "$REPO_DIR/package-lock.json" ]; then
  die "package.json or package-lock.json is missing in $REPO_DIR."
fi
if [ -f "$APP_ROOT/.env" ]; then
  warn "$APP_ROOT/.env exists outside the repository layout. Move production secrets into $ENV_FILE and remove the old copy."
fi
if [ -f "$SHARED_DIR/legacy.env" ]; then
  warn "Legacy .env is preserved at $SHARED_DIR/legacy.env (root-only). Review and remove it after migrating any needed settings; production uses $ENV_FILE."
fi
DIRTY_STATUS="$(as_deploy "$GIT_CMD" -C "$REPO_DIR" status --porcelain 2>/dev/null | head -n 20 || true)"
if [ -n "$DIRTY_STATUS" ]; then
  warn "The repository has uncommitted changes. They are preserved but are NOT deployed: releases are built from committed commits only. Commit and push them, then deploy."
  printf '%s\n' "$DIRTY_STATUS" >&2
fi
log "Release repository: $REPO_DIR (owner ${DEPLOY_USER}, runtime account trustnobody has read-only access)"

# ---------- internal deploy token ----------
if [ -n "$EXISTING_DEPLOY_TOKEN" ]; then
  DEPLOY_TOKEN="$EXISTING_DEPLOY_TOKEN"
else
  DEPLOY_TOKEN="$("$NODE_BIN" -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
fi
[[ "$DEPLOY_TOKEN" =~ ^[A-Za-z0-9_-]{32,}$ ]] || die "DEPLOY_TOKEN in $ENV_FILE is invalid: it must be at least 32 characters of A-Z, a-z, 0-9, _ or -. Remove the line and rerun setup to generate a new token."

# ---------- initial release (isolated directory) ----------
log "Preparing the active release"
CURRENT_NOW="$(current_sha || true)"
INITIAL_ACTIVATION=0
if [ -n "$CURRENT_NOW" ] && release_ready "$CURRENT_NOW"; then
  log "Active release already prepared: $CURRENT_NOW"
else
  HEAD_SHA="$(as_deploy "$GIT_CMD" -C "$REPO_DIR" rev-parse HEAD)" || die "Cannot read HEAD commit in $REPO_DIR."
  if ! build_release "$HEAD_SHA"; then
    die "Initial release build failed. The running service was not changed."
  fi
  set_symlink "$CURRENT_LINK" "$HEAD_SHA" || die "Could not create the current release symlink."
  record_history "initial" "$HEAD_SHA" "$(tag_for_sha "$HEAD_SHA" || echo -)" "setup"
  state_set LAST_OK_SHA "$HEAD_SHA"
  state_set LAST_OK_TAG "$(tag_for_sha "$HEAD_SHA" || true)"
  INITIAL_ACTIVATION=1
  log "Activated initial release $HEAD_SHA"
fi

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
  printf 'DEPLOY_TOKEN=%s\n' "$DEPLOY_TOKEN"
} > "$TMP_DIR/trust-nobody.env"
chmod 600 "$TMP_DIR/trust-nobody.env"

ENV_CHANGED=0
if [ -f "$ENV_FILE" ] && cmp -s "$TMP_DIR/trust-nobody.env" "$ENV_FILE" && [ "$(stat -c '%a %U %G' "$ENV_FILE")" = "600 root root" ]; then
  log "Environment file unchanged: $ENV_FILE"
else
  backup_file "$ENV_FILE" "trust-nobody.env"
  install -m 600 -o root -g root "$TMP_DIR/trust-nobody.env" "$ENV_FILE"
  ENV_CHANGED=1
  log "Environment file written: $ENV_FILE (root:root, mode 600, DEPLOY_TOKEN set)"
fi
[ "$(stat -c '%a %U %G' "$ENV_FILE")" = "600 root root" ] || die "$ENV_FILE must be owned by root:root with mode 600 (is: $(stat -c '%a %U %G' "$ENV_FILE"))."

# ---------- systemd unit, limits, auto-deploy units and config ----------
sed "s|^ExecStart=/usr/bin/node |ExecStart=${NODE_BIN} |" "$SCRIPT_DIR/trust-nobody.service" > "$TMP_DIR/trust-nobody.service"
grep -q "^ExecStart=${NODE_BIN} " "$TMP_DIR/trust-nobody.service" || die "Could not render the systemd unit ExecStart line."
grep -q "^WorkingDirectory=${APP_ROOT}/current$" "$TMP_DIR/trust-nobody.service" || die "The systemd unit must use WorkingDirectory=${APP_ROOT}/current."

cat > "$TMP_DIR/10-limits.conf" <<'EOF'
[Service]
# Resource limits reviewed for Oracle Cloud Always Free AMD micro:
# 945 MiB RAM, 2.5 GiB swap, 1 shared OCPU. The game keeps RAM and CPU priority;
# deployment work runs in trust-nobody-autodeploy.service with separate limits.
# App 448M + deploy 384M = 832M hard cap, below usable RAM; deployment is also
# killed first by OOM score. Raise MemoryMax only after measuring with ROOM_MAX
# higher than 50 and a real load test. Pre-deploy resource checks defer work
# when free memory, swap, CPU load or disk space is under pressure.
MemoryHigh=320M
MemoryMax=448M
MemorySwapMax=768M
CPUQuota=120%
OOMScoreAdjust=-200
EOF

if [ ! -f "$AUTO_DEPLOY_CONF" ]; then
  cat > "$TMP_DIR/autodeploy.conf" <<'EOF'
# TRUST NOBODY automatic deployment settings (root-owned, mode 644).
# AUTO_DEPLOY_ENABLED: true or false. The timer also checks this value at each run.
AUTO_DEPLOY_ENABLED=true
# How often trust-nobody-autodeploy.timer checks for approved release tags.
AUTO_DEPLOY_INTERVAL=5min
# Existing matches may finish up to this many seconds before a planned restart.
DRAIN_TIMEOUT_SECONDS=180
# Pre-deployment resource checks. Deployments are deferred (retried by the
# timer, recorded as deferred in history) when any threshold is below/above.
DEPLOY_MIN_FREE_MB=512
DEPLOY_MIN_AVAILABLE_MB=192
DEPLOY_MIN_SWAP_FREE_MB=96
DEPLOY_MAX_LOAD_PER_CPU=2.0
EOF
  install -m 644 -o root -g root "$TMP_DIR/autodeploy.conf" "$AUTO_DEPLOY_CONF"
  log "Created auto-deploy config: $AUTO_DEPLOY_CONF (enabled, every 5min, drain timeout 180s)"
else
  chown root:root "$AUTO_DEPLOY_CONF"
  chmod 644 "$AUTO_DEPLOY_CONF"
  # Add new resource settings to a config created by an older setup, without
  # changing values that the operator already set.
  ensure_conf_default() {
    local key="$1" val="$2"
    if ! grep -Eq "^${key}=" "$AUTO_DEPLOY_CONF"; then
      if [ -s "$AUTO_DEPLOY_CONF" ] && [ "$(tail -c 1 "$AUTO_DEPLOY_CONF" | wc -l | tr -d ' ')" = "0" ]; then
        printf '\n' >> "$AUTO_DEPLOY_CONF"
      fi
      printf '%s=%s\n' "$key" "$val" >> "$AUTO_DEPLOY_CONF"
    fi
  }
  ensure_conf_default DEPLOY_MIN_FREE_MB 512
  ensure_conf_default DEPLOY_MIN_AVAILABLE_MB 192
  ensure_conf_default DEPLOY_MIN_SWAP_FREE_MB 96
  ensure_conf_default DEPLOY_MAX_LOAD_PER_CPU 2.0
  log "Keeping existing auto-deploy config (missing resource settings added): $AUTO_DEPLOY_CONF"
fi
AUTO_INTERVAL="$(auto_deploy_interval)"
DRAIN_SECS="$(drain_timeout_seconds)"
if auto_deploy_enabled; then AUTO_ENABLED_NOW=1; else AUTO_ENABLED_NOW=0; fi

sed "s|__AUTO_DEPLOY_INTERVAL__|${AUTO_INTERVAL}|g" "$SCRIPT_DIR/trust-nobody-autodeploy.timer" > "$TMP_DIR/trust-nobody-autodeploy.timer"
grep -q "^OnUnitActiveSec=${AUTO_INTERVAL}$" "$TMP_DIR/trust-nobody-autodeploy.timer" || die "Could not render the auto-deploy timer interval."
cp "$SCRIPT_DIR/trust-nobody-autodeploy.service" "$TMP_DIR/trust-nobody-autodeploy.service"
grep -q "^ExecStart=/bin/bash ${TRUSTED_DEPLOY_DIR}/auto-deploy-ol9.sh$" "$TMP_DIR/trust-nobody-autodeploy.service" \
  || die "The auto-deploy unit must execute the root-owned trusted script in ${TRUSTED_DEPLOY_DIR}."

# Install the root-owned trusted operational bundle. Repository scripts are
# writable by the deployment user and must never be executed as root by the
# systemd service or by routine sudo commands.
install_trusted_deploy_bundle() {
  local f mode
  install -d -m 755 -o root -g root "$TRUSTED_DEPLOY_DIR"
  for f in common-ol9.sh migrate-lib.sh setup-ol9.sh release-ol9.sh update-ol9.sh \
           rollback-ol9.sh status-ol9.sh auto-deploy-ol9.sh; do
    [ -f "$SCRIPT_DIR/$f" ] || die "Trusted deploy bundle is missing ${f}."
    install -m 755 -o root -g root "$SCRIPT_DIR/$f" "${TRUSTED_DEPLOY_DIR}/${f}"
  done
  for f in trust-nobody.service trust-nobody-autodeploy.service trust-nobody-autodeploy.timer Caddyfile; do
    [ -f "$SCRIPT_DIR/$f" ] || die "Trusted deploy bundle is missing ${f}."
    mode=644
    install -m "$mode" -o root -g root "$SCRIPT_DIR/$f" "${TRUSTED_DEPLOY_DIR}/${f}"
  done
  chown -R root:root "$TRUSTED_DEPLOY_DIR"
  find "$TRUSTED_DEPLOY_DIR" -xdev -perm -o+w -print -quit | grep -q . \
    && die "World-writable files exist in ${TRUSTED_DEPLOY_DIR}."
  log "Installed root-owned trusted deploy bundle: ${TRUSTED_DEPLOY_DIR}"
}
install_trusted_deploy_bundle

declare -A FILE_CHANGED=() FILE_EXISTED=()
install_systemd_file() {
  local src="$1" dest="$2" name="$3"
  if [ -f "$dest" ]; then FILE_EXISTED["$name"]=1; else FILE_EXISTED["$name"]=0; fi
  FILE_CHANGED["$name"]=0
  if [ ! -f "$dest" ] || ! cmp -s "$src" "$dest"; then
    backup_file "$dest" "$name"
    install -m 644 -o root -g root "$src" "$dest"
    FILE_CHANGED["$name"]=1
    log "Installed ${dest}"
  else
    log "Unchanged: ${dest}"
  fi
}
install_systemd_file "$TMP_DIR/trust-nobody.service" "$SERVICE_FILE" "trust-nobody.service"
install -d -m 755 -o root -g root "$DROPIN_DIR"
install_systemd_file "$TMP_DIR/10-limits.conf" "$DROPIN_FILE" "10-limits.conf"
install_systemd_file "$TMP_DIR/trust-nobody-autodeploy.service" "$AUTO_SERVICE_FILE" "trust-nobody-autodeploy.service"
install_systemd_file "$TMP_DIR/trust-nobody-autodeploy.timer" "$AUTO_TIMER_FILE" "trust-nobody-autodeploy.timer"

restore_systemd_files() {
  local name dest
  for name in trust-nobody.service 10-limits.conf trust-nobody-autodeploy.service trust-nobody-autodeploy.timer; do
    case "$name" in
      trust-nobody.service) dest="$SERVICE_FILE" ;;
      10-limits.conf) dest="$DROPIN_FILE" ;;
      trust-nobody-autodeploy.service) dest="$AUTO_SERVICE_FILE" ;;
      trust-nobody-autodeploy.timer) dest="$AUTO_TIMER_FILE" ;;
    esac
    [ "${FILE_CHANGED[$name]:-0}" = "1" ] || continue
    if [ "${FILE_EXISTED[$name]:-0}" = "1" ] && [ -n "$BACKUP_DIR" ] && [ -f "${BACKUP_DIR}/${name}" ]; then
      cp -a "${BACKUP_DIR}/${name}" "$dest"
    else
      rm -f "$dest"
    fi
  done
}

if [ "${FILE_CHANGED[trust-nobody.service]:-0}" = "1" ] || [ "${FILE_CHANGED[10-limits.conf]:-0}" = "1" ] \
   || [ "${FILE_CHANGED[trust-nobody-autodeploy.service]:-0}" = "1" ] || [ "${FILE_CHANGED[trust-nobody-autodeploy.timer]:-0}" = "1" ]; then
  if command -v systemd-analyze >/dev/null 2>&1; then
    if ! systemd-analyze verify "$SERVICE_FILE" "$AUTO_SERVICE_FILE" "$AUTO_TIMER_FILE" > "$TMP_DIR/verify.out" 2>&1; then
      cat "$TMP_DIR/verify.out" >&2
      restore_systemd_files
      die "systemd unit validation failed; previous systemd files restored."
    fi
    [ -s "$TMP_DIR/verify.out" ] && cat "$TMP_DIR/verify.out" >&2
  else
    warn "systemd-analyze not found; skipping unit verification."
  fi
  systemctl daemon-reload
fi

# Stop the auto-deploy timer during setup (setup holds the deployment lock).
# It is re-enabled or disabled according to AUTO_DEPLOY_ENABLED at the end.
if systemctl is-active --quiet "$AUTO_TIMER_NAME" 2>/dev/null; then
  systemctl stop "$AUTO_TIMER_NAME" || true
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
  if caddy_has_internal_protection "$CADDYFILE"; then
    log "Existing Caddy configuration for ${DOMAIN} already proxies to 127.0.0.1:8787 and blocks /api/internal; keeping it unchanged"
  else
    log "Existing Caddy configuration for ${DOMAIN} is valid; merging /api/internal and /api/internal/* -> 404 protection"
    if ! merge_caddy_internal_protection "$CADDYFILE" "$TMP_DIR/Caddyfile.merged" "$DOMAIN"; then
      die "Could not safely merge /api/internal protection into ${CADDYFILE}. Add a rule to the ${DOMAIN} site that returns 404 for /api/internal and /api/internal/*, then rerun setup. The existing configuration was not changed."
    fi
    if ! caddy validate --config "$TMP_DIR/Caddyfile.merged" --adapter caddyfile >/dev/null 2>&1; then
      caddy validate --config "$TMP_DIR/Caddyfile.merged" --adapter caddyfile >&2 || true
      die "The merged Caddy configuration failed validation; the existing configuration was not changed."
    fi
    backup_file "$CADDYFILE" "Caddyfile"
    install -m 644 -o root -g root "$TMP_DIR/Caddyfile.merged" "$CADDYFILE"
    if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
      if [ -n "$BACKUP_DIR" ] && [ -f "$BACKUP_DIR/Caddyfile" ]; then cp -a "$BACKUP_DIR/Caddyfile" "$CADDYFILE"; fi
      die "Installed merged Caddy configuration failed validation; the previous configuration was restored."
    fi
    CADDY_CHANGED=1
    log "Merged Caddy configuration installed and validated: ${CADDYFILE} (backup: ${BACKUP_DIR:-none}/Caddyfile)"
  fi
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
NEED_RESTART=0
if [ "$ENV_CHANGED" -eq 1 ] || [ "${FILE_CHANGED[trust-nobody.service]:-0}" = "1" ] \
   || [ "${FILE_CHANGED[10-limits.conf]:-0}" = "1" ] || [ "$INITIAL_ACTIVATION" -eq 1 ]; then
  NEED_RESTART=1
fi
systemctl is-active --quiet "$SERVICE" || NEED_RESTART=1
systemctl enable "$SERVICE" >/dev/null 2>&1 || true
if [ "$NEED_RESTART" -eq 1 ]; then
  log "Starting/restarting ${SERVICE} with the active release"
  systemctl restart "$SERVICE"
else
  log "${SERVICE} is already running with the current configuration; no restart needed"
fi

LOCAL_HEALTH_SHA="$(current_sha || true)"
if ! wait_local_health "$LOCAL_HEALTH_SHA"; then
  print_service_logs
  die "The game server did not become healthy (or did not report release ${LOCAL_HEALTH_SHA:-unknown}) on 127.0.0.1:${GAME_PORT}. Fix the error above and rerun the script."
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
if ! wait_https_health; then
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

# Internal deploy endpoints: status works with the token, anonymous calls are
# rejected on loopback and the public HTTPS route is blocked.
INTERNAL_STATUS="$(internal_request GET /api/internal/status "$DEPLOY_TOKEN" || true)"
if ! printf '%s' "$INTERNAL_STATUS" | grep -q '"activeMatches"'; then
  die "Internal deploy status endpoint did not answer with the deploy token. Check DEPLOY_TOKEN in ${ENV_FILE} and ${SERVICE} logs."
fi
NOAUTH_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 -X POST "http://127.0.0.1:${GAME_PORT}/api/internal/drain" || true)"
[ "$NOAUTH_CODE" = "403" ] || die "Internal drain endpoint is not protected against unauthenticated calls (HTTP ${NOAUTH_CODE})."
for INTERNAL_PATH in /api/internal /api/internal/ /api/internal/status /api/internal/drain; do
  PUBLIC_INTERNAL_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 8 "https://${DOMAIN}${INTERNAL_PATH}" || true)"
  case "$PUBLIC_INTERNAL_CODE" in
    403|404) ;;
    *) die "Public internal deploy path ${INTERNAL_PATH} should be blocked (expected HTTP 403 or 404, got ${PUBLIC_INTERNAL_CODE})." ;;
  esac
done
log "Internal deploy endpoints verified: token works on loopback, anonymous calls get ${NOAUTH_CODE}, /api/internal and /api/internal/* are blocked publicly"

SECRET_BODY="$TMP_DIR/body.txt"
check_secret_path() {
  local base="$1" path="$2" code
  code="$(curl -sS -o "$SECRET_BODY" -w '%{http_code}' --max-time 8 "${base}${path}" || true)"
  if grep -qE 'DATABASE_URL=|DEPLOY_TOKEN=|postgres(ql)?://|SQLite format' "$SECRET_BODY" 2>/dev/null; then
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
[ "$(file_owner "$APP_ROOT")" = "root" ] || die "$APP_ROOT must be owned by root (found $(file_owner "$APP_ROOT"))."
[ "$(file_owner "$RELEASES_DIR")" = "root" ] || die "$RELEASES_DIR must be owned by root."
[ "$(file_owner "$REPO_DIR")" = "$DEPLOY_USER" ] || die "$REPO_DIR must be owned by ${DEPLOY_USER}."
if [ -L "$CURRENT_LINK" ] && [ "$(file_owner "$CURRENT_LINK")" != "root" ]; then
  die "$CURRENT_LINK must be owned by root."
fi
for CHECK_DIR in "$REPO_DIR" "$RELEASES_DIR"; do
  if find "$CHECK_DIR" -xdev -perm -o+w -print -quit | grep -q .; then
    die "World-writable files exist in $CHECK_DIR."
  fi
done
[ "$(stat -c '%a %U %G' "$AUTO_DEPLOY_CONF")" = "644 root root" ] || die "$AUTO_DEPLOY_CONF must be root:root 644."
[ "$(file_owner "$(dirname "$LOCK_FILE")")" = "root" ] || die "$(dirname "$LOCK_FILE") must be owned by root."
[ "$(file_owner "$TRUSTED_DEPLOY_DIR")" = "root" ] || die "$TRUSTED_DEPLOY_DIR must be owned by root."
for TRUSTED_SCRIPT in common-ol9.sh migrate-lib.sh release-ol9.sh update-ol9.sh rollback-ol9.sh status-ol9.sh auto-deploy-ol9.sh; do
  [ -f "${TRUSTED_DEPLOY_DIR}/${TRUSTED_SCRIPT}" ] || die "Missing trusted deploy script: ${TRUSTED_DEPLOY_DIR}/${TRUSTED_SCRIPT}"
  [ "$(file_owner "${TRUSTED_DEPLOY_DIR}/${TRUSTED_SCRIPT}")" = "root" ] || die "${TRUSTED_DEPLOY_DIR}/${TRUSTED_SCRIPT} must be owned by root."
done
if find "$TRUSTED_DEPLOY_DIR" -xdev \( -group "$(id -gn "$DEPLOY_USER")" -o -perm -o+w \) -print -quit | grep -q .; then
  die "Trusted deploy bundle is group-writable by ${DEPLOY_USER} or world-writable."
fi
grep -q "^ExecStart=/bin/bash ${TRUSTED_DEPLOY_DIR}/auto-deploy-ol9.sh$" "$AUTO_SERVICE_FILE" \
  || die "Auto-deploy service does not execute the root-owned trusted script."
SVC_EXEC="$(systemctl show -p ExecStart --value "$SERVICE" 2>/dev/null || true)"
if [ -n "$SVC_EXEC" ] && printf '%s' "$SVC_EXEC" | grep -q "${REPO_DIR}/"; then
  die "The ${SERVICE} service must not execute code from ${REPO_DIR}."
fi
log "Ownership and permissions verified: repository=${DEPLOY_USER}, releases/shared/state=root, service=trustnobody (read-only), current symlink=root, trusted scripts=root (${TRUSTED_DEPLOY_DIR})"

# Enable or disable the auto-deploy timer according to the config file.
if [ "$AUTO_ENABLED_NOW" -eq 1 ]; then
  systemctl enable "$AUTO_TIMER_NAME" >/dev/null 2>&1 || warn "Could not enable ${AUTO_TIMER_NAME}."
  systemctl restart "$AUTO_TIMER_NAME" || warn "Could not start ${AUTO_TIMER_NAME}."
  log "Auto-deploy timer enabled and started: every ${AUTO_INTERVAL}, drain timeout ${DRAIN_SECS}s"
else
  systemctl disable --now "$AUTO_TIMER_NAME" >/dev/null 2>&1 || true
  log "Auto-deploy timer disabled by AUTO_DEPLOY_ENABLED=false in ${AUTO_DEPLOY_CONF}"
fi

if [ "$SSL_MODE" = "verify" ]; then
  if [ -n "$SSL_CA_PATH" ]; then
    TLS_SUMMARY="verified TLS (CA: ${SSL_CA_PATH})"
  else
    TLS_SUMMARY="verified TLS (system CA store)"
  fi
else
  TLS_SUMMARY="encrypted TLS without certificate verification (DATABASE_SSL=require)"
fi

ACTIVE_SHA="$(current_sha || echo unknown)"
PREV_SHA="$(link_sha "$PREVIOUS_LINK" || echo none)"
cat <<EOF

Done.

Active release   : ${ACTIVE_SHA} (previous: ${PREV_SHA})
Layout           : ${APP_ROOT}/{repository,releases,current,previous,shared}
Game server      : https://${DOMAIN}
Website URL      : ${PAGES_URL}
Allowed origins  : ${ALLOWED_ORIGINS}
Backend bind     : ${GAME_HOST}:${GAME_PORT} (loopback only)
Service account  : trustnobody (repository owned by ${DEPLOY_USER}; releases read-only)
Env file         : ${ENV_FILE} (root:root, mode 600; internal DEPLOY_TOKEN set)
Database TLS     : ${TLS_SUMMARY}
ROOM_MAX         : ${ROOM_MAX} (initial untested value for the 1 GB host)
App limits       : MemoryHigh=320M MemoryMax=448M MemorySwapMax=768M CPUQuota=120% OOMScoreAdjust=-200
Auto-deploy      : ${AUTO_DEPLOY_CONF} (enabled=${AUTO_ENABLED_NOW}, interval=${AUTO_INTERVAL}, drain=${DRAIN_SECS}s)
Deploy scripts   : ${TRUSTED_DEPLOY_DIR}/ (root-owned trusted copies)
Logs             : journalctl -u ${SERVICE} -f
Status           : sudo bash ${TRUSTED_DEPLOY_DIR}/status-ol9.sh
Manual update    : sudo bash ${TRUSTED_DEPLOY_DIR}/release-ol9.sh --tag <approved-tag>
Rollback         : sudo bash ${TRUSTED_DEPLOY_DIR}/rollback-ol9.sh --to-previous
History/listing  : sudo bash ${TRUSTED_DEPLOY_DIR}/rollback-ol9.sh --list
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
