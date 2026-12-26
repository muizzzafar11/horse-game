#!/usr/bin/env bash
# TRUST NOBODY - safe update and automatic rollback for Oracle Linux 9.
#
# Run on the VM as root:
#   sudo bash /opt/trust-nobody/deploy/oracle/update-ol9.sh
#
# Steps:
#   1. fetch origin/trust-nobody and fast-forward the clean deployment checkout
#   2. install production dependencies as the deployment user (never as root),
#      with C/C++ build tools only if native compilation is needed
#   3. validate that the new server code loads and the systemd env file is safe
#   4. restart trust-nobody and check the local and public HTTPS health endpoints
#   5. on failure, reset to the previous commit, reinstall its dependencies,
#      restart and verify again
#
# It never edits /etc/trust-nobody.env, Caddy, the systemd unit, or the database.
# Optional environment variables:
#   TN_REF=<ref>        commit/branch to deploy (default: origin/trust-nobody after fetch)
#   TN_SKIP_PUBLIC_CHECK=1  gate only on the local health check
set -Eeuo pipefail
umask 022

APP_DIR="${TN_APP_DIR:-/opt/trust-nobody}"
BRANCH="${TN_BRANCH:-trust-nobody}"
ENV_FILE="/etc/trust-nobody.env"
SERVICE="trust-nobody"
CADDYFILE="/etc/caddy/Caddyfile"
DEPS_STAMP="/var/lib/trust-nobody/deps.sha256"
GAME_PORT=8787

log() { printf '\n==> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run this script with sudo: sudo bash deploy/oracle/update-ol9.sh"

# Run from a temporary copy so a pulled version of this file cannot change the
# script while it is executing.
if [ "${TN_UPDATE_STABLE:-0}" != "1" ]; then
  SELF_COPY="$(mktemp "${TMPDIR:-/tmp}/trust-nobody-update.XXXXXX")"
  cp "${BASH_SOURCE[0]}" "$SELF_COPY"
  chmod 700 "$SELF_COPY"
  set +e
  TN_UPDATE_STABLE=1 TN_APP_DIR="$APP_DIR" bash "$SELF_COPY" "$@"
  RC=$?
  set -e
  rm -f "$SELF_COPY"
  exit "$RC"
fi

exec 9>/run/lock/trust-nobody-deploy.lock || die "Cannot open the deployment lock file."
flock -n 9 || die "Another setup or update is running."

[ -d "$APP_DIR/.git" ] || die "$APP_DIR is not a git repository."
[ -f "$APP_DIR/package-lock.json" ] || die "package-lock.json is missing in $APP_DIR."
[ -f "$ENV_FILE" ] || die "$ENV_FILE is missing. Run deploy/oracle/setup-ol9.sh first."
[ "$(stat -c '%a %U %G' "$ENV_FILE")" = "600 root root" ] \
  || die "$ENV_FILE must be owned by root:root with mode 600."
command -v node >/dev/null 2>&1 || die "Node.js is not installed."
command -v npm >/dev/null 2>&1 || die "npm is not installed."
command -v runuser >/dev/null 2>&1 || die "runuser is not installed."

DEPLOY_USER="${TN_DEPLOY_USER:-$(stat -c '%U' "$APP_DIR")}"
if [ "$DEPLOY_USER" = "root" ]; then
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

# Install dependencies for the current checkout. tsx is in dependencies on the
# current branch; old commits (before the move) need devDependencies for tsx.
install_deps_for_checkout() {
  local mode_flags=() tsx_in_prod=0 ok=0 retried=0
  if PKG_JSON="$APP_DIR/package.json" node -e "const p=require(process.env.PKG_JSON); process.exit(p.dependencies && p.dependencies.tsx ? 0 : 1)"; then
    tsx_in_prod=1
  fi
  if [ "$tsx_in_prod" -eq 1 ]; then
    mode_flags=(--omit=dev)
  else
    warn "This commit lists tsx as a devDependency; installing devDependencies as the fallback."
    mode_flags=(--include=dev)
  fi
  while [ "$ok" -eq 0 ]; do
    if as_deploy env NODE_OPTIONS="--max-old-space-size=512" NPM_CONFIG_UPDATE_NOTIFIER=false \
         npm ci "${mode_flags[@]}" --no-audit --no-fund --prefer-offline; then
      ok=1
      break
    fi
    if [ "$retried" -eq 0 ] && install_build_tools_if_missing; then
      retried=1
      continue
    fi
    return 1
  done
  [ -d "$APP_DIR/node_modules/tsx" ] || return 1
  install -d -m 755 -o root -g root "$(dirname "$DEPS_STAMP")"
  deps_stamp_value > "$DEPS_STAMP.tmp"
  install -m 644 -o root -g root "$DEPS_STAMP.tmp" "$DEPS_STAMP"
  rm -f "$DEPS_STAMP.tmp"
  return 0
}

restart_and_check() {
  if ! systemctl restart "$SERVICE"; then return 1; fi
  if ! wait_for_local_health; then return 1; fi
  if [ "${TN_SKIP_PUBLIC_CHECK:-0}" != "1" ] && [ -n "$DOMAIN" ]; then
    if ! wait_for_https_health; then return 1; fi
  fi
  return 0
}

print_service_logs() {
  echo "--- systemctl status ${SERVICE} ---" >&2
  systemctl status "$SERVICE" --no-pager -l >&2 || true
  echo "--- last log lines ---" >&2
  journalctl -u "$SERVICE" -n 80 --no-pager >&2 || true
  if [ -n "$DOMAIN" ]; then
    echo "--- last caddy lines ---" >&2
    journalctl -u caddy -n 20 --no-pager >&2 || true
  fi
}

cd "$APP_DIR" || die "Cannot enter $APP_DIR"
DOMAIN="$(detect_caddy_domain "$CADDYFILE" || true)"
if [ -n "$DOMAIN" ]; then
  [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || DOMAIN=""
fi

# Keep ownership with the deployment account so git pull and npm ci work there.
if [ "$(stat -c '%U' "$APP_DIR")" != "$DEPLOY_USER" ] || find "$APP_DIR" -xdev ! -user "$DEPLOY_USER" -print -quit | grep -q .; then
  log "Restoring ownership of $APP_DIR to ${DEPLOY_USER}:${DEPLOY_GROUP}"
  chown -R "$DEPLOY_USER:$DEPLOY_GROUP" "$APP_DIR"
fi
chmod -R u+rwX,go+rX,go-w "$APP_DIR"
if [ -e "$APP_DIR/.env" ]; then chmod 600 "$APP_DIR/.env"; fi

CURRENT_BRANCH="$(as_deploy git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"
[ "$CURRENT_BRANCH" = "$BRANCH" ] || die "Expected branch ${BRANCH}, but $APP_DIR is on '${CURRENT_BRANCH}'. Switch branches or set TN_BRANCH."
if [ -n "$(as_deploy git -C "$APP_DIR" status --porcelain --untracked-files=no)" ]; then
  die "Tracked files in $APP_DIR have local changes. Commit or remove them before updating."
fi

PREV_COMMIT="$(as_deploy git -C "$APP_DIR" rev-parse HEAD)"
log "Current commit: ${PREV_COMMIT} (branch ${BRANCH})"
log "Fetching origin/${BRANCH}"
as_deploy env GIT_TERMINAL_PROMPT=0 git -C "$APP_DIR" fetch --prune origin "$BRANCH" || die "git fetch failed. Check network access and deploy key/permissions."
TARGET_REF="${TN_REF:-origin/${BRANCH}}"
NEW_COMMIT="$(as_deploy git -C "$APP_DIR" rev-parse --verify "${TARGET_REF}^{commit}")" || die "Cannot resolve ref '${TARGET_REF}'."
if [ "$NEW_COMMIT" = "$PREV_COMMIT" ]; then
  log "Already up to date at ${PREV_COMMIT}. No restart needed."
  exit 0
fi

log "Updating ${PREV_COMMIT:0:12} -> ${NEW_COMMIT:0:12}"
as_deploy env GIT_TERMINAL_PROMPT=0 git -C "$APP_DIR" merge --ff-only "$NEW_COMMIT" \
  || die "git merge --ff-only failed (remote history diverged). Nothing was changed."

NEED_INSTALL=1
STAMP_NOW="$(deps_stamp_value)"
if [ -f "$DEPS_STAMP" ] && [ "$(cat "$DEPS_STAMP" 2>/dev/null || true)" = "$STAMP_NOW" ] \
   && [ -d "$APP_DIR/node_modules/tsx" ] && [ -f "$APP_DIR/node_modules/.package-lock.json" ]; then
  if PKG_JSON="$APP_DIR/package.json" node -e "const p=require(process.env.PKG_JSON); process.exit(p.dependencies && p.dependencies.tsx ? 0 : 1)"; then
    NEED_INSTALL=0
  fi
fi
if [ "$NEED_INSTALL" -eq 1 ]; then
  log "Installing dependencies as ${DEPLOY_USER}"
  if ! install_deps_for_checkout; then
    warn "Dependency installation failed for ${NEW_COMMIT}. Rolling back."
    if ! as_deploy env GIT_TERMINAL_PROMPT=0 git -C "$APP_DIR" reset --hard "$PREV_COMMIT"; then
      die "Rollback checkout failed. Restore manually: sudo -u ${DEPLOY_USER} git -C ${APP_DIR} reset --hard ${PREV_COMMIT}"
    fi
    if ! install_deps_for_checkout; then
      print_service_logs
      die "Rollback dependency install failed. Restore manually and check npm ci output."
    fi
    if restart_and_check; then warn "Rolled back to ${PREV_COMMIT:0:12}; the service is healthy."; exit 1; fi
    print_service_logs
    die "Rollback finished but health checks failed. Inspect the logs above."
  fi
else
  log "Dependencies unchanged (lockfile stamp matches); skipping npm ci"
fi

log "Validating that the new server code loads with production dependencies"
if ! as_deploy env NODE_OPTIONS="--max-old-space-size=256" node --import tsx -e "import('./src/server/index.ts').then(() => console.log('imports ok'))" >/dev/null; then
  warn "The new code failed to load. Rolling back to ${PREV_COMMIT:0:12}."
  if ! as_deploy env GIT_TERMINAL_PROMPT=0 git -C "$APP_DIR" reset --hard "$PREV_COMMIT"; then
    die "Rollback checkout failed. Restore manually: sudo -u ${DEPLOY_USER} git -C ${APP_DIR} reset --hard ${PREV_COMMIT}"
  fi
  if ! install_deps_for_checkout; then
    die "Rollback dependency install failed. Restore manually and check npm ci output."
  fi
  if restart_and_check; then warn "Rolled back to ${PREV_COMMIT:0:12}; the service is healthy."; exit 1; fi
  print_service_logs
  die "Rollback finished but health checks failed. Inspect the logs above."
fi

log "Restarting ${SERVICE} and checking health"
if restart_and_check; then
  log "Update complete: ${NEW_COMMIT:0:12} is running and healthy."
  if [ -n "$DOMAIN" ]; then log "Public health: https://${DOMAIN}/api/health"; fi
  exit 0
fi

print_service_logs
warn "Health checks failed for ${NEW_COMMIT:0:12}. Rolling back to ${PREV_COMMIT:0:12}."
if ! as_deploy env GIT_TERMINAL_PROMPT=0 git -C "$APP_DIR" reset --hard "$PREV_COMMIT"; then
  die "Rollback checkout failed. Restore manually: sudo -u ${DEPLOY_USER} git -C ${APP_DIR} reset --hard ${PREV_COMMIT}"
fi
if ! install_deps_for_checkout; then
  die "Rollback dependency install failed. Restore manually and check npm ci output."
fi
if restart_and_check; then
  warn "Rolled back to ${PREV_COMMIT:0:12}; the service is healthy again."
  exit 1
fi
print_service_logs
die "Rollback failed health checks. Manual intervention is required; inspect the logs above."
