#!/usr/bin/env bash
# Shared helpers for TRUST NOBODY Oracle Linux 9 release deployment scripts.
# Source this file from the deploy scripts. Do not execute it directly.
#
# Layout:
#   /opt/trust-nobody/repository           git checkout owned by the deploy user (opc)
#   /opt/trust-nobody/releases/<sha>       immutable prepared releases (dependencies installed)
#   /opt/trust-nobody/current              symlink -> releases/<active-sha>
#   /opt/trust-nobody/previous             symlink -> releases/<previous-sha>
#   /opt/trust-nobody/shared               history and preserved legacy data
#   /usr/local/lib/trust-nobody-deploy     root-owned trusted deploy scripts (never repo scripts)
#   /etc/trust-nobody.env                  root:root 600 runtime environment
#   /etc/trust-nobody-autodeploy.conf      root-controlled auto-deploy settings
#
# In production all paths are fixed. TN_* overrides (paths, commands and
# simulated resource values) are honoured only when TN_TEST_MODE=1 so a stray
# environment variable cannot redirect a root deployment.
# shellcheck shell=bash
# shellcheck disable=SC2034

TEST_MODE="${TN_TEST_MODE:-0}"
APP_USER="trustnobody"
SERVICE="trust-nobody"
BRANCH="trust-nobody"

if [ "$TEST_MODE" = "1" ]; then
  APP_ROOT="${TN_APP_ROOT:-/opt/trust-nobody}"
  REPO_DIR="${TN_REPOSITORY_DIR:-$APP_ROOT/repository}"
  RELEASES_DIR="${TN_RELEASES_DIR:-$APP_ROOT/releases}"
  CURRENT_LINK="${TN_CURRENT_LINK:-$APP_ROOT/current}"
  PREVIOUS_LINK="${TN_PREVIOUS_LINK:-$APP_ROOT/previous}"
  SHARED_DIR="${TN_SHARED_DIR:-$APP_ROOT/shared}"
  TRUSTED_DEPLOY_DIR="${TN_TRUSTED_DEPLOY_DIR:-$APP_ROOT/trusted-deploy}"
  ENV_FILE="${TN_ENV_FILE:-/etc/trust-nobody.env}"
  AUTO_DEPLOY_CONF="${TN_AUTO_DEPLOY_CONF:-/etc/trust-nobody-autodeploy.conf}"
  CA_FILE="${TN_CA_FILE:-/etc/trust-nobody-ca.crt}"
  CADDYFILE="${TN_CADDYFILE:-/etc/caddy/Caddyfile}"
  SYSTEMD_DIR="${TN_SYSTEMD_DIR:-/etc/systemd/system}"
  STATE_DIR="${TN_STATE_DIR:-/var/lib/trust-nobody}"
  STATE_FILE="${TN_STATE_FILE:-$STATE_DIR/auto-deploy.state}"
  HISTORY_FILE="${TN_HISTORY_FILE:-$SHARED_DIR/deploy-history.log}"
  EMERGENCY_LOG="${TN_EMERGENCY_LOG:-$SHARED_DIR/emergency-overrides.log}"
  TAG_LEDGER_FILE="${TN_TAG_LEDGER_FILE:-$STATE_DIR/release-tag-ledger}"
  LOCK_FILE="${TN_LOCK_FILE:-/run/trust-nobody/deploy.lock}"
  NPM_CACHE_DIR="${TN_NPM_CACHE_DIR:-/var/cache/trust-nobody/npm}"
  GAME_PORT="${TN_GAME_PORT:-8787}"
  GAME_HOST="${TN_GAME_HOST:-127.0.0.1}"
  KEEP_RELEASES="${TN_KEEP_RELEASES:-3}"
  HEALTH_RETRIES="${TN_HEALTH_RETRIES:-45}"
  HEALTH_SLEEP="${TN_HEALTH_SLEEP:-1}"
  HTTPS_RETRIES="${TN_HTTPS_RETRIES:-20}"
  HTTPS_SLEEP="${TN_HTTPS_SLEEP:-2}"
  DRAIN_POLL_SECONDS="${TN_DRAIN_POLL_SECONDS:-2}"
  SYSTEMCTL_CMD="${TN_SYSTEMCTL:-systemctl}"
  CURL_CMD="${TN_CURL:-curl}"
  NPM_CMD="${TN_NPM:-npm}"
  GIT_CMD="${TN_GIT:-git}"
  NODE_CMD="${TN_NODE:-node}"
  TAR_CMD="${TN_TAR:-tar}"
  RSYNC_CMD="${TN_RSYNC:-rsync}"
  DATE_CMD="${TN_DATE:-date}"
else
  TEST_MODE="0"
  APP_ROOT="/opt/trust-nobody"
  REPO_DIR="$APP_ROOT/repository"
  RELEASES_DIR="$APP_ROOT/releases"
  CURRENT_LINK="$APP_ROOT/current"
  PREVIOUS_LINK="$APP_ROOT/previous"
  SHARED_DIR="$APP_ROOT/shared"
  TRUSTED_DEPLOY_DIR="/usr/local/lib/trust-nobody-deploy"
  ENV_FILE="/etc/trust-nobody.env"
  AUTO_DEPLOY_CONF="/etc/trust-nobody-autodeploy.conf"
  CA_FILE="/etc/trust-nobody-ca.crt"
  CADDYFILE="/etc/caddy/Caddyfile"
  SYSTEMD_DIR="/etc/systemd/system"
  STATE_DIR="/var/lib/trust-nobody"
  STATE_FILE="$STATE_DIR/auto-deploy.state"
  HISTORY_FILE="$SHARED_DIR/deploy-history.log"
  EMERGENCY_LOG="$SHARED_DIR/emergency-overrides.log"
  TAG_LEDGER_FILE="$STATE_DIR/release-tag-ledger"
  LOCK_FILE="/run/trust-nobody/deploy.lock"
  NPM_CACHE_DIR="/var/cache/trust-nobody/npm"
  GAME_PORT="8787"
  GAME_HOST="127.0.0.1"
  KEEP_RELEASES="3"
  HEALTH_RETRIES="45"
  HEALTH_SLEEP="1"
  HTTPS_RETRIES="20"
  HTTPS_SLEEP="2"
  DRAIN_POLL_SECONDS="2"
  SYSTEMCTL_CMD="systemctl"
  CURL_CMD="curl"
  NPM_CMD="npm"
  GIT_CMD="git"
  NODE_CMD="node"
  TAR_CMD="tar"
  RSYNC_CMD="rsync"
  DATE_CMD="date"
fi

DOMAIN="${TN_DOMAIN:-}"
DEPLOY_USER="${TN_DEPLOY_USER:-}"
DEPLOY_GROUP=""
DEPLOY_HOME=""
LOCK_HELD=0

log() { printf '\n==> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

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

conf_get() { env_get "$1" "$AUTO_DEPLOY_CONF"; }

file_owner() {
  if stat -c '%U' "$1" >/dev/null 2>&1; then stat -c '%U' "$1"; else stat -f '%Su' "$1"; fi
}

file_mode() {
  if stat -c '%a' "$1" >/dev/null 2>&1; then stat -c '%a' "$1"; else stat -f '%Lp' "$1"; fi
}

# ---------- trusted root script execution ----------
# Root must never execute the deployment-user-writable copy of an operational
# script. Setup installs a root-owned copy under TRUSTED_DEPLOY_DIR, and the
# systemd unit calls that copy. A repository copy is refused if it differs
# from the installed trusted copy.
guard_trusted_execution() {
  local script="$1" name real trusted
  [ "$TEST_MODE" = "1" ] && return 0
  name="$(basename "$script")"
  real="$(readlink -f "$script" 2>/dev/null || printf '%s' "$script")"
  trusted="${TRUSTED_DEPLOY_DIR}/${name}"
  if [ "$real" = "$trusted" ]; then return 0; fi
  if [ -f "$trusted" ] && cmp -s "$script" "$trusted"; then return 0; fi
  die "Refusing to run ${script} as root: repository scripts are writable by the deployment user. Run ${trusted} instead, or rerun setup-ol9.sh to install a reviewed copy."
}

# ---------- locking (atomic mkdir lock with stale-PID recovery) ----------
acquire_lock() {
  local lock_dir="${LOCK_FILE}.d" pid
  mkdir -p "$(dirname "$LOCK_FILE")" 2>/dev/null || true
  if [ -L "$lock_dir" ]; then
    die "Refusing to use symbolic link as deployment lock: $lock_dir"
  fi
  if mkdir "$lock_dir" 2>/dev/null; then
    printf '%s\n' "$$" > "$lock_dir/pid"
    LOCK_HELD=1
    return 0
  fi
  if [ -f "$lock_dir/pid" ]; then
    pid="$(cat "$lock_dir/pid" 2>/dev/null || true)"
    if [ -n "$pid" ] && [[ "$pid" =~ ^[0-9]+$ ]] && ! kill -0 "$pid" 2>/dev/null; then
      warn "Removing stale deployment lock (PID $pid is gone)."
      rm -rf "$lock_dir"
      if mkdir "$lock_dir" 2>/dev/null; then
        printf '%s\n' "$$" > "$lock_dir/pid"
        LOCK_HELD=1
        return 0
      fi
    fi
  fi
  die "Another deployment operation is running (lock: $lock_dir)."
}

release_lock() {
  if [ "$LOCK_HELD" = "1" ]; then
    rm -rf "${LOCK_FILE}.d"
    LOCK_HELD=0
  fi
}

require_root() {
  if [ "$TEST_MODE" != "1" ] && [ "$(id -u)" -ne 0 ]; then
    die "Run this script with sudo (root is required)."
  fi
}

# ---------- accounts ----------
resolve_deploy_user() {
  if [ -z "$DEPLOY_USER" ] && [ -d "$REPO_DIR" ]; then
    DEPLOY_USER="$(file_owner "$REPO_DIR")"
  fi
  if [ -z "$DEPLOY_USER" ] && [ -d "$APP_ROOT" ]; then
    DEPLOY_USER="$(file_owner "$APP_ROOT")"
  fi
  if [ -z "$DEPLOY_USER" ] || [ "$DEPLOY_USER" = "root" ]; then
    if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
      DEPLOY_USER="$SUDO_USER"
    fi
  fi
  if [ -z "$DEPLOY_USER" ] || [ "$DEPLOY_USER" = "root" ]; then
    die "Set TN_DEPLOY_USER to the non-root account that owns the repository (for example opc)."
  fi
  if [ "$TEST_MODE" != "1" ]; then
    id -u "$DEPLOY_USER" >/dev/null 2>&1 || die "Deployment user '${DEPLOY_USER}' does not exist."
  fi
  [ "$DEPLOY_USER" != "$APP_USER" ] || die "The deployment account must not be ${APP_USER}."
  if [ "$TEST_MODE" = "1" ]; then
    DEPLOY_GROUP="$(id -gn 2>/dev/null || echo test)"
  else
    DEPLOY_GROUP="$(id -gn "$DEPLOY_USER")"
  fi
  if [ "$TEST_MODE" = "1" ]; then
    DEPLOY_HOME="${HOME:-/tmp}"
  else
    DEPLOY_HOME="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
    [ -n "$DEPLOY_HOME" ] || DEPLOY_HOME="/home/${DEPLOY_USER}"
  fi
}

# Run commands as the deployment user with a minimal, root-independent
# environment. Application installation and git work never run as root.
as_deploy() {
  if [ "$TEST_MODE" = "1" ]; then
    env HOME="$DEPLOY_HOME" NPM_CONFIG_CACHE="$NPM_CACHE_DIR" "$@"
  else
    runuser -u "$DEPLOY_USER" -- env -i \
      HOME="$DEPLOY_HOME" \
      PATH="/usr/local/bin:/usr/bin:/bin" \
      USER="$DEPLOY_USER" LOGNAME="$DEPLOY_USER" \
      LANG="C.UTF-8" LC_ALL="C.UTF-8" \
      NPM_CONFIG_CACHE="$NPM_CACHE_DIR" \
      NPM_CONFIG_UPDATE_NOTIFIER="false" \
      "$@"
  fi
}

ensure_npm_cache() {
  mkdir -p "$NPM_CACHE_DIR"
  if [ "$TEST_MODE" != "1" ]; then
    chown -R "$DEPLOY_USER:$DEPLOY_GROUP" "$NPM_CACHE_DIR"
    chmod 750 "$NPM_CACHE_DIR"
  fi
}

own_deploy_path() {
  local path="$1"
  if [ "$TEST_MODE" = "1" ]; then
    chmod -R u+rwX,go+rX,go-w "$path" 2>/dev/null || true
    return 0
  fi
  chown -R "$DEPLOY_USER:$DEPLOY_GROUP" "$path"
  chmod -R u+rwX,go+rX,go-w "$path"
}

# All git repository reads and fetches run as the deployment user. Root parses
# immutable commit objects and symlinks only.
git_repo() {
  if [ "$TEST_MODE" != "1" ] && [ "$(id -u)" -ne 0 ]; then
    GIT_TERMINAL_PROMPT=0 "$GIT_CMD" -C "$REPO_DIR" "$@"
    return $?
  fi
  as_deploy env GIT_TERMINAL_PROMPT=0 "$GIT_CMD" -C "$REPO_DIR" "$@"
}

# ---------- domain and config ----------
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

detect_domain() {
  if [ -n "$DOMAIN" ]; then return 0; fi
  DOMAIN="$(detect_caddy_domain "$CADDYFILE" || true)"
  case "$DOMAIN" in
    ""|*[!A-Za-z0-9.-]*) DOMAIN="" ;;
  esac
}

conf_int() {
  local key="$1" def="$2" min="$3" max="$4" v
  v="$(trim "$(conf_get "$key" || true)")"
  if [ -z "$v" ]; then printf '%s' "$def"; return 0; fi
  if ! [[ "$v" =~ ^[0-9]+$ ]] || [ "$v" -lt "$min" ] || [ "$v" -gt "$max" ]; then
    warn "Invalid ${key}='${v}' in ${AUTO_DEPLOY_CONF}; using ${def}."
    printf '%s' "$def"
    return 0
  fi
  printf '%s' "$v"
}

conf_float() {
  local key="$1" def="$2" min="$3" max="$4" v ok
  v="$(trim "$(conf_get "$key" || true)")"
  if [ -z "$v" ]; then printf '%s' "$def"; return 0; fi
  if ! [[ "$v" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
    warn "Invalid ${key}='${v}' in ${AUTO_DEPLOY_CONF}; using ${def}."
    printf '%s' "$def"
    return 0
  fi
  ok="$(awk -v v="$v" -v lo="$min" -v hi="$max" 'BEGIN { print (v >= lo && v <= hi) ? 1 : 0 }')"
  if [ "$ok" != "1" ]; then
    warn "Invalid ${key}='${v}' in ${AUTO_DEPLOY_CONF}; using ${def}."
    printf '%s' "$def"
    return 0
  fi
  printf '%s' "$v"
}

auto_deploy_enabled() {
  local v
  v="$(trim "$(conf_get AUTO_DEPLOY_ENABLED || true)")"
  case "${v:-true}" in
    true|TRUE|1|yes|on) return 0 ;;
    false|FALSE|0|no|off) return 1 ;;
    *) warn "Unknown AUTO_DEPLOY_ENABLED='${v}' in ${AUTO_DEPLOY_CONF}; treating automatic deployment as disabled."; return 1 ;;
  esac
}

drain_timeout_seconds() {
  local v
  v="$(trim "$(conf_get DRAIN_TIMEOUT_SECONDS || true)")"
  v="${v:-180}"
  if ! [[ "$v" =~ ^[0-9]+$ ]] || [ "$v" -gt 1800 ]; then
    warn "Invalid DRAIN_TIMEOUT_SECONDS; using 180."
    v=180
  fi
  printf '%s' "$v"
}

auto_deploy_interval() {
  local v
  v="$(trim "$(conf_get AUTO_DEPLOY_INTERVAL || true)")"
  v="${v:-5min}"
  if ! [[ "$v" =~ ^[0-9]+(s|min|h|d)$ ]]; then
    warn "Invalid AUTO_DEPLOY_INTERVAL='${v}'; using 5min."
    v="5min"
  fi
  printf '%s' "$v"
}

deploy_min_free_mb() {
  if [ "$TEST_MODE" = "1" ] && [ -n "${TN_MIN_FREE_MB:-}" ]; then
    printf '%s' "$TN_MIN_FREE_MB"
    return 0
  fi
  conf_int DEPLOY_MIN_FREE_MB 512 64 8192
}

# ---------- state and history ----------
state_get() {
  local key="$1" line=""
  [ -f "$STATE_FILE" ] || return 0
  line="$(grep -E "^${key}=" "$STATE_FILE" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  printf '%s' "${line#*=}"
}

state_set() {
  local key="$1" value="$2" tmp
  mkdir -p "$(dirname "$STATE_FILE")"
  touch "$STATE_FILE"
  if [ "$TEST_MODE" != "1" ]; then chmod 600 "$STATE_FILE"; fi
  tmp="${STATE_FILE}.tmp.$$"
  awk -v k="$key" -v v="$value" '
    BEGIN { done = 0 }
    $0 ~ ("^" k "=") { if (!done) { print k "=" v; done = 1 } ; next }
    { print }
    END { if (!done) print k "=" v }
  ' "$STATE_FILE" > "$tmp"
  mv -f "$tmp" "$STATE_FILE"
}

state_clear() {
  local key="$1" tmp
  [ -f "$STATE_FILE" ] || return 0
  tmp="${STATE_FILE}.tmp.$$"
  grep -v -E "^${key}=" "$STATE_FILE" > "$tmp" || true
  mv -f "$tmp" "$STATE_FILE"
}

now_utc() { "$DATE_CMD" -u +%Y-%m-%dT%H:%M:%SZ; }

record_history() {
  local status="$1" sha="$2" tag="${3:--}" mode="${4:--}"
  [ -n "$tag" ] || tag="-"
  [ -n "$mode" ] || mode="-"
  mkdir -p "$(dirname "$HISTORY_FILE")"
  printf '%s\t%s\t%s\t%s\t%s\n' "$(now_utc)" "$status" "$sha" "$tag" "$mode" >> "$HISTORY_FILE"
  chmod 644 "$HISTORY_FILE" 2>/dev/null || true
}

record_emergency_override() {
  local sha="$1" tag="${2:--}" reason="$3" actor="${4:-operator}"
  mkdir -p "$(dirname "$EMERGENCY_LOG")"
  printf '%s\t%s\t%s\t%s\t%s\n' "$(now_utc)" "$sha" "$tag" "$actor" "$reason" >> "$EMERGENCY_LOG"
  chmod 644 "$EMERGENCY_LOG" 2>/dev/null || true
  warn "EMERGENCY OVERRIDE recorded in ${EMERGENCY_LOG}: ${reason}"
}

# ---------- symlinks and releases ----------
link_sha() {
  local tab="$1" target raw
  [ -L "$tab" ] || return 1
  target="$(readlink "$tab")" || return 1
  raw="$(basename "$target")"
  [[ "$raw" =~ ^[0-9a-f]{40}$ ]] || return 1
  printf '%s' "$raw"
}

current_sha() { link_sha "$CURRENT_LINK"; }

list_release_shas() {
  local dir sha shas=()
  [ -d "$RELEASES_DIR" ] || return 0
  for dir in "$RELEASES_DIR"/*; do
    [ -d "$dir" ] || continue
    sha="$(basename "$dir")"
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || continue
    shas+=("$sha")
  done
  if [ "${#shas[@]}" -gt 0 ]; then printf '%s\n' "${shas[@]}" | sort -r; fi
}

release_ready() {
  local sha="$1"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  [ -d "$RELEASES_DIR/$sha" ] && [ -f "$RELEASES_DIR/$sha/package.json" ] && [ -d "$RELEASES_DIR/$sha/node_modules/tsx" ]
}

atomic_replace() {
  local src="$1" dst="$2"
  if mv -Tf "$src" "$dst" 2>/dev/null; then return 0; fi
  if command -v "$NODE_CMD" >/dev/null 2>&1 || [ -x "$NODE_CMD" ]; then
    "$NODE_CMD" -e "require('node:fs').renameSync(process.argv[1], process.argv[2])" "$src" "$dst" && return 0
  fi
  mv -f "$src" "$dst"
}

set_symlink() {
  local link="$1" sha="$2" tmp
  if [ -z "$sha" ]; then rm -f "$link"; return 0; fi
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  [ -d "$RELEASES_DIR/$sha" ] || return 1
  tmp="${link}.tmp.$$"
  rm -f "$tmp"
  ln -s "releases/$sha" "$tmp" || return 1
  atomic_replace "$tmp" "$link" || return 1
  if [ "$TEST_MODE" != "1" ] && [ "$(id -u)" -eq 0 ]; then chown -h root:root "$link"; fi
}

switch_release() {
  local new_sha="$1" old_sha="${2:-}"
  if [ -n "$old_sha" ] && [ "$old_sha" != "$new_sha" ] && [ -d "$RELEASES_DIR/$old_sha" ]; then
    set_symlink "$PREVIOUS_LINK" "$old_sha" || return 1
  fi
  set_symlink "$CURRENT_LINK" "$new_sha"
}

ensure_layout_dirs() {
  if [ "$TEST_MODE" != "1" ] && [ "$(id -u)" -eq 0 ]; then
    install -d -m 755 -o root -g root "$APP_ROOT" "$RELEASES_DIR" "$SHARED_DIR" "$STATE_DIR" "$(dirname "$LOCK_FILE")"
  else
    mkdir -p "$APP_ROOT" "$RELEASES_DIR" "$SHARED_DIR" "$STATE_DIR" "$(dirname "$LOCK_FILE")"
  fi
}

ensure_disk_space() {
  local need_mb avail_mb
  need_mb="$(deploy_min_free_mb)"
  avail_mb="$(df -Pk "$RELEASES_DIR" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')"
  [ -n "$avail_mb" ] || return 0
  if [ "$avail_mb" -lt "$need_mb" ]; then
    warn "Low disk space (${avail_mb} MiB free, need ${need_mb} MiB). Pruning old releases first."
    prune_releases
    avail_mb="$(df -Pk "$RELEASES_DIR" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')"
    if [ -n "$avail_mb" ] && [ "$avail_mb" -lt "$need_mb" ]; then
      warn "Not enough free disk space (${avail_mb} MiB free, need ${need_mb} MiB)."
      return 1
    fi
  fi
  return 0
}

prune_releases() {
  local cur prev keep=" " sha count=0 dir line
  cur="$(current_sha || true)"
  prev="$(link_sha "$PREVIOUS_LINK" || true)"
  if [ -n "$cur" ]; then keep="${keep}${cur} "; count=$((count + 1)); fi
  if [ -n "$prev" ] && [ "$prev" != "$cur" ]; then keep="${keep}${prev} "; count=$((count + 1)); fi
  if [ -f "$HISTORY_FILE" ]; then
    while IFS=$'\t' read -r _ status sha _tag _mode; do
      case "$status" in success|initial) ;; *) continue ;; esac
      [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || continue
      case "$keep" in *" $sha "*) continue ;; esac
      [ "$count" -lt "$KEEP_RELEASES" ] || break
      keep="${keep}${sha} "
      count=$((count + 1))
    done < <(awk '{ a[NR] = $0 } END { for (i = NR; i >= 1; i--) print a[i] }' "$HISTORY_FILE")
  fi
  for dir in "$RELEASES_DIR"/*; do
    [ -d "$dir" ] || continue
    sha="$(basename "$dir")"
    case "$sha" in
      .build-*) rm -rf "$dir"; continue ;;
    esac
    case "$keep" in
      *" $sha "*) ;;
      *) log "Pruning old release ${sha}"; rm -rf "$dir" ;;
    esac
  done
  if [ -n "$cur" ] && [ ! -d "$RELEASES_DIR/$cur" ]; then warn "Active release directory is missing: $cur"; fi
  if [ -n "$prev" ] && [ ! -d "$RELEASES_DIR/$prev" ]; then rm -f "$PREVIOUS_LINK"; fi
}

# ---------- pre-deployment resource preflight ----------
# Defer a deployment when the host is under pressure. The timer tries again on
# the next tick; no failed marker is recorded. Thresholds are configurable in
# /etc/trust-nobody-autodeploy.conf (or TN_* overrides in TEST_MODE).
preflight_deploy_resources() {
  local reasons=() need_mb avail_mb free_mb after_mb
  local mem_avail_mb="" swap_total_mb="" swap_free_mb="" loadavg="" ncpu=""
  local min_avail min_swap max_load

  need_mb="$(deploy_min_free_mb)"
  avail_mb="$(df -Pk "$RELEASES_DIR" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')"
  if [ -n "$avail_mb" ] && [ "$avail_mb" -lt "$need_mb" ]; then
    log "Low disk space (${avail_mb} MiB free, need ${need_mb} MiB). Pruning old releases first."
    prune_releases
    after_mb="$(df -Pk "$RELEASES_DIR" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')"
    if [ -n "$after_mb" ] && [ "$after_mb" -lt "$need_mb" ]; then
      reasons+=("disk: ${after_mb} MiB free, need ${need_mb} MiB")
    fi
  fi

  if [ "$TEST_MODE" != "1" ] || [ "${TN_TEST_RESOURCE_CHECK:-0}" = "1" ]; then
    if [ "$TEST_MODE" = "1" ]; then
      mem_avail_mb="${TN_TEST_AVAILABLE_MB:-512}"
      swap_total_mb="${TN_TEST_SWAP_TOTAL_MB:-2560}"
      swap_free_mb="${TN_TEST_SWAP_FREE_MB:-512}"
      loadavg="${TN_TEST_LOADAVG:-0.10}"
      ncpu="${TN_TEST_NCPU:-2}"
    else
      if [ ! -r /proc/meminfo ] || [ ! -r /proc/loadavg ]; then
        warn "Cannot read /proc/meminfo or /proc/loadavg; deferring deployment."
        return 1
      fi
      mem_avail_mb="$(awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo)"
      swap_total_mb="$(awk '/^SwapTotal:/ { print int($2 / 1024) }' /proc/meminfo)"
      swap_free_mb="$(awk '/^SwapFree:/ { print int($2 / 1024) }' /proc/meminfo)"
      loadavg="$(awk '{ print $1 }' /proc/loadavg)"
      ncpu="$(nproc 2>/dev/null || echo 1)"
    fi
    min_avail="$(conf_int DEPLOY_MIN_AVAILABLE_MB 192 32 2048)"
    min_swap="$(conf_int DEPLOY_MIN_SWAP_FREE_MB 96 0 4096)"
    max_load="$(conf_float DEPLOY_MAX_LOAD_PER_CPU 2.0 0.1 64)"
    if [ -z "$mem_avail_mb" ] || [ "$mem_avail_mb" -lt "$min_avail" ]; then
      reasons+=("memory: ${mem_avail_mb:-unknown} MiB available, need ${min_avail} MiB")
    fi
    if [ -n "$swap_total_mb" ] && [ "$swap_total_mb" -gt 0 ] && [ -n "$swap_free_mb" ] && [ "$swap_free_mb" -lt "$min_swap" ]; then
      reasons+=("swap: ${swap_free_mb} MiB free, need ${min_swap} MiB")
    fi
    if [ -n "$loadavg" ] && [ -n "$ncpu" ] && [ "$ncpu" -gt 0 ]; then
      if awk -v l="$loadavg" -v n="$ncpu" -v m="$max_load" 'BEGIN { exit !((l / n) > m) }'; then
        reasons+=("cpu: load1 ${loadavg} across ${ncpu} CPU(s), limit ${max_load} per CPU")
      fi
    fi
    free_mb="${after_mb:-$avail_mb}"
    if [ "${#reasons[@]}" -eq 0 ]; then
      log "Resource preflight passed: disk=${free_mb:-unknown}MiB free, memory=${mem_avail_mb}MiB available, swap=${swap_free_mb}MiB free, load1=${loadavg}/${ncpu} CPU"
    fi
  fi

  if [ "${#reasons[@]}" -gt 0 ]; then
    local r
    for r in "${reasons[@]}"; do warn "Resource pressure detected: ${r}."; done
    return 1
  fi
  return 0
}

# ---------- build tools check (installed by setup, never by auto-deploy) ----------
build_tools_available() {
  local spec c
  if [ "$TEST_MODE" = "1" ]; then return 0; fi
  for spec in gcc g++ make python3; do
    c="$spec"
    if ! command -v "$c" >/dev/null 2>&1; then
      warn "Native build tool '${c}' is missing. Run setup-ol9.sh on the server to install gcc, gcc-c++, make and python3."
      return 1
    fi
  done
  return 0
}

# Prepare an isolated release directory from a committed git SHA. No files in
# the repository working tree or the active release are modified. Git reads
# and npm ci run as the deployment user; builds never invoke dnf or root-run
# npm lifecycle scripts.
build_release() {
  local sha="$1" dir tmp flags
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { warn "Invalid release commit: ${sha}"; return 1; }
  dir="$RELEASES_DIR/$sha"
  [ -d "$REPO_DIR/.git" ] || { warn "Git repository not found at $REPO_DIR"; return 1; }
  if release_ready "$sha"; then
    log "Release ${sha} is already prepared; skipping dependency installation"
    return 0
  fi
  ensure_disk_space || return 1
  build_tools_available || return 1
  log "Preparing release ${sha} in an isolated directory"
  tmp="${RELEASES_DIR}/.build-${sha}-$$"
  rm -rf "$RELEASES_DIR"/.build-* "$tmp"
  mkdir -p "$tmp"
  if ! git_repo archive "$sha" | "$TAR_CMD" -x -C "$tmp"; then
    warn "git archive failed for ${sha}"
    rm -rf "$tmp"
    return 1
  fi
  if [ ! -f "$tmp/package.json" ] || [ -L "$tmp/package.json" ] \
     || [ ! -f "$tmp/package-lock.json" ] || [ -L "$tmp/package-lock.json" ]; then
    warn "Release archive for ${sha} is missing regular package.json or package-lock.json files"
    rm -rf "$tmp"
    return 1
  fi
  own_deploy_path "$tmp"
  ensure_npm_cache
  flags=(--omit=dev)
  if ! PKG_JSON="$tmp/package.json" as_deploy "$NODE_CMD" -e "const p=require(process.env.PKG_JSON); process.exit(p.dependencies && p.dependencies.tsx ? 0 : 1)"; then
    warn "Commit ${sha} lists tsx as a devDependency; using --include=dev as a compatibility fallback."
    flags=(--include=dev)
  fi
  if ! ( cd "$tmp" && as_deploy env NODE_OPTIONS="--max-old-space-size=256" "$NPM_CMD" ci "${flags[@]}" --no-audit --no-fund --prefer-offline ); then
    warn "npm ci failed for release ${sha}"
    rm -rf "$tmp"
    return 1
  fi
  if [ ! -d "$tmp/node_modules/tsx" ]; then
    warn "tsx is missing after npm ci in release ${sha}"
    rm -rf "$tmp"
    return 1
  fi
  if [ "${TN_VALIDATE_RELEASE:-1}" = "1" ] && [ "$TEST_MODE" != "1" ]; then
    if ! ( cd "$tmp" && as_deploy env NODE_OPTIONS="--max-old-space-size=192" "$NODE_CMD" --import tsx -e "import('./src/server/index.ts').then(() => console.log('imports ok'))" >/dev/null ); then
      warn "Release ${sha} failed the server import validation"
      rm -rf "$tmp"
      return 1
    fi
  fi
  own_deploy_path "$tmp"
  rm -rf "$dir"
  mv "$tmp" "$dir"
  log "Release directory ready: ${dir}"
  return 0
}

# ---------- git and approved releases ----------
tag_for_sha() {
  local sha="$1"
  [ -d "$REPO_DIR/.git" ] || return 1
  git_repo tag --points-at "$sha" --list 'release-*' 2>/dev/null \
    | grep -E '^release-[0-9]{8}-[0-9]{6}$' | sort -r | head -n 1
}

newest_release_tag() {
  [ -d "$REPO_DIR/.git" ] || return 1
  git_repo tag -l 'release-*' 2>/dev/null \
    | grep -E '^release-[0-9]{8}-[0-9]{6}$' | sort -r | head -n 1
}

repo_is_shallow() {
  [ "$(git_repo rev-parse --is-shallow-repository 2>/dev/null || echo false)" = "true" ]
}

# Fixed authorization remote. In production the URL is hard-coded so a
# deployment-user change to .git/config cannot redirect release authorization
# to a fake repository. Tests use the repository's local origin path.
origin_url() {
  if [ "$TEST_MODE" = "1" ]; then
    if [ -n "${TN_ORIGIN_URL:-}" ]; then printf '%s' "$TN_ORIGIN_URL"; return 0; fi
    "$GIT_CMD" -C "$REPO_DIR" config --get remote.origin.url 2>/dev/null || true
  else
    printf '%s' "https://github.com/muizzzafar11/trust-nobody.git"
  fi
}

fetch_origin() {
  local url
  url="$(origin_url)"
  [ -n "$url" ] || return 1
  as_deploy env GIT_TERMINAL_PROMPT=0 "$GIT_CMD" -C "$REPO_DIR" fetch --prune --force --tags "$url" \
    "+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}"
}

fetch_branch() {
  local url
  url="$(origin_url)"
  [ -n "$url" ] || return 1
  as_deploy env GIT_TERMINAL_PROMPT=0 "$GIT_CMD" -C "$REPO_DIR" fetch --prune --force --tags "$url" \
    "+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}"
}

# Query the fixed remote directly for release tags. Output records sorted by
# tag name (newest first):
#   annotated<TAB>tag<TAB>tag-object-sha<TAB>commit-sha
#   lightweight<TAB>tag<TAB>object-sha<TAB>-
# Local tag refs in the opc-owned repository are never trusted for approval.
remote_tag_listing() {
  local url listing
  url="$(origin_url)"
  [ -n "$url" ] || { warn "Cannot determine the git origin URL for release authorization."; return 1; }
  listing="$(as_deploy env GIT_TERMINAL_PROMPT=0 "$GIT_CMD" ls-remote --tags "$url" 2>/dev/null)" || return 1
  printf '%s\n' "$listing" | awk '
    {
      sha = $1; ref = $2
      if (ref !~ /^refs\/tags\//) next
      tag = ref; sub(/^refs\/tags\//, "", tag)
      peeled = 0
      if (tag ~ /\^\{\}$/) { sub(/\^\{\}$/, "", tag); peeled = 1 }
      if (tag !~ /^release-[0-9]{8}-[0-9]{6}$/) next
      seen[tag] = 1
      if (peeled) { commit[tag] = sha; has_peel[tag] = 1 }
      else { obj[tag] = sha }
    }
    END {
      for (t in seen) {
        if (has_peel[t]) printf "annotated\t%s\t%s\t%s\n", t, obj[t], commit[t]
        else printf "lightweight\t%s\t%s\t-\n", t, obj[t]
      }
    }
  ' | sort -t $'\t' -k2,2r
}

# Print the annotated remote tag "object-sha<TAB>commit-sha" for a tag, or
# nothing when the tag is absent or not annotated on the remote.
remote_tag_info() {
  local tag="$1"
  remote_tag_listing | awk -F'\t' -v t="$tag" '$1 == "annotated" && $2 == t { print $3 "\t" $4; exit }'
}

# Newest annotated remote release tag whose commit equals the requested SHA.
remote_tag_for_commit() {
  local sha="$1"
  remote_tag_listing | awk -F'\t' -v sha="$sha" '$1 == "annotated" && $4 == sha { print $2; exit }'
}

# Record the first-seen tag object and commit for every remote release-* tag.
# Only annotated tags on the fixed remote are accepted. A tag that is replaced
# or redirected to another object/commit is refused (fail closed).
verify_release_tags() {
  local type tag obj commit listing line rec_obj rec_commit rec_ts
  listing="$(remote_tag_listing)" || {
    warn "Release authorization failed: cannot query remote release tags."
    return 1
  }
  while IFS=$'\t' read -r type tag obj commit; do
    [ -n "$tag" ] || continue
    if [ "$type" != "annotated" ]; then
      warn "Release authorization failed: tag ${tag} is not an annotated tag."
      return 1
    fi
    if ! [[ "$obj" =~ ^[0-9a-f]{40}$ ]] || ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
      warn "Release authorization failed: tag ${tag} does not resolve to a commit."
      return 1
    fi
    line="$(awk -F'\t' -v t="$tag" '$1 == t { print; exit }' "$TAG_LEDGER_FILE" 2>/dev/null || true)"
    if [ -n "$line" ]; then
      IFS=$'\t' read -r _ rec_obj rec_commit rec_ts <<< "$line"
      if [ "$rec_obj" != "$obj" ] || [ "$rec_commit" != "$commit" ]; then
        warn "Release authorization failed: tag ${tag} was replaced or redirected (recorded ${rec_ts}: commit ${rec_commit}, tag object ${rec_obj}; now commit ${commit}, tag object ${obj})."
        return 1
      fi
    else
      mkdir -p "$(dirname "$TAG_LEDGER_FILE")"
      printf '%s\t%s\t%s\t%s\n' "$tag" "$obj" "$commit" "$(now_utc)" >> "$TAG_LEDGER_FILE"
      if [ "$TEST_MODE" != "1" ]; then
        chmod 600 "$TAG_LEDGER_FILE"
        chown root:root "$TAG_LEDGER_FILE" 2>/dev/null || true
      fi
      log "Recorded first-seen approved tag: ${tag} -> ${commit}"
    fi
  done <<< "$listing"
  return 0
}

# Print "tag<TAB>sha" for the newest approved release that may be deployed, or
# nothing. An approved release is an annotated release-YYYYMMDD-HHMMSS tag on
# the fixed remote (created by the release workflow with CI success and
# environment approval), whose commit is on origin/BRANCH and is a descendant
# of the active release. A failed deploy or a manual rollback sets a floor tag:
# only strictly newer tags are automatic candidates until an explicit retry
# clears the markers.
select_approved_release() {
  local type tag obj sha branch_sha floor failed_tag blocked_tag failed_sha blocked_sha current rec listing
  listing="$(remote_tag_listing)" || return 1
  branch_sha="$(git_repo rev-parse --verify "origin/${BRANCH}^{commit}" 2>/dev/null || true)"
  [ -n "$branch_sha" ] || return 1
  failed_tag="$(state_get LAST_FAILED_TAG || true)"
  blocked_tag="$(state_get BLOCKED_TAG || true)"
  failed_sha="$(state_get LAST_FAILED_SHA || true)"
  blocked_sha="$(state_get BLOCKED_SHA || true)"
  current="$(current_sha || true)"
  floor="$(printf '%s\n%s\n' "$failed_tag" "$blocked_tag" | sort | tail -n 1)"
  while IFS=$'\t' read -r type tag obj sha; do
    [ -n "$tag" ] || continue
    [ "$type" = "annotated" ] || continue
    if [ -n "$floor" ] && ! [[ "$tag" > "$floor" ]]; then
      break
    fi
    rec="$(awk -F'\t' -v t="$tag" '$1 == t { print $3; exit }' "$TAG_LEDGER_FILE" 2>/dev/null || true)"
    if [ -n "$rec" ] && [ "$rec" != "$sha" ]; then
      warn "Refusing tag ${tag}: commit ${sha} does not match the recorded approved commit ${rec}."
      return 1
    fi
    if [ "$sha" = "$failed_sha" ] || [ "$sha" = "$blocked_sha" ]; then continue; fi
    if ! git_repo cat-file -e "${sha}^{commit}" 2>/dev/null; then
      warn "Skipping tag ${tag}: commit ${sha} is not present locally; run a fetch."
      continue
    fi
    if ! git_repo merge-base --is-ancestor "$sha" "$branch_sha" 2>/dev/null; then
      warn "Skipping tag ${tag}: commit is not on origin/${BRANCH}."
      continue
    fi
    if [ "$sha" = "$current" ]; then continue; fi
    if [ -n "$current" ] && git_repo cat-file -e "${current}^{commit}" 2>/dev/null; then
      if ! git_repo merge-base --is-ancestor "$current" "$sha" 2>/dev/null; then
        warn "Skipping tag ${tag}: it is not newer than the active release commit."
        continue
      fi
    fi
    printf '%s\t%s\n' "$tag" "$sha"
    return 0
  done <<< "$listing"
  return 1
}

# ---------- health and draining ----------
wait_local_health() {
  local expected="${1:-}" _ body
  for _ in $(seq 1 "$HEALTH_RETRIES"); do
    if body="$("$CURL_CMD" -fsS --max-time 3 "http://127.0.0.1:${GAME_PORT}/api/health" 2>/dev/null)"; then
      if [ -n "$expected" ]; then
        case "$body" in
          *'"release":'*)
            case "$body" in
              *"\"release\":\"${expected}\""*) return 0 ;;
            esac
            ;;
          *) return 0 ;;
        esac
      else
        return 0
      fi
    fi
    [ "$HEALTH_SLEEP" = "0" ] || sleep "$HEALTH_SLEEP"
  done
  return 1
}

wait_https_health() {
  local expected="${1:-}" _ body
  detect_domain
  [ -n "$DOMAIN" ] || return 0
  for _ in $(seq 1 "$HTTPS_RETRIES"); do
    if body="$("$CURL_CMD" -fsS --max-time 6 "https://${DOMAIN}/api/health" 2>/dev/null)"; then
      if [ -n "$expected" ]; then
        case "$body" in
          *'"release":'*)
            case "$body" in
              *"\"release\":\"${expected}\""*) return 0 ;;
            esac
            ;;
          *) return 0 ;;
        esac
      else
        return 0
      fi
    fi
    [ "$HTTPS_SLEEP" = "0" ] || sleep "$HTTPS_SLEEP"
  done
  return 1
}

internal_request() {
  local method="$1" path="$2" token="$3" cfg rc out
  cfg="$(umask 077; mktemp "${TMPDIR:-/tmp}/tn-deploy-curl.XXXXXX")"
  printf 'header = "x-deploy-token: %s"\n' "$token" > "$cfg"
  if [ "$method" = "GET" ]; then
    if out="$("$CURL_CMD" -fsS --max-time 5 --config "$cfg" "http://127.0.0.1:${GAME_PORT}${path}")"; then rc=0; else rc=$?; fi
  else
    if out="$("$CURL_CMD" -fsS --max-time 5 --config "$cfg" -X "$method" -H 'content-type: application/json' -d '{}' "http://127.0.0.1:${GAME_PORT}${path}")"; then rc=0; else rc=$?; fi
  fi
  rm -f "$cfg"
  if [ "$rc" -eq 0 ]; then printf '%s' "$out"; fi
  return "$rc"
}

drain_service() {
  local token timeout deadline status_json active
  token="$(env_get DEPLOY_TOKEN "$ENV_FILE")"
  if [ -z "$token" ]; then
    warn "DEPLOY_TOKEN is not set in ${ENV_FILE}; skipping graceful drain."
    return 0
  fi
  if ! wait_local_health; then
    warn "Backend is not healthy before deployment; skipping drain."
    return 0
  fi
  timeout="$(drain_timeout_seconds)"
  log "Requesting graceful drain (timeout ${timeout}s; existing matches may finish, new matches are refused)"
  if ! internal_request POST /api/internal/drain "$token" >/dev/null 2>&1; then
    warn "Drain endpoint is not available (older release?); continuing without drain."
    return 0
  fi
  deadline=$(( $(date +%s) + timeout ))
  while :; do
    status_json="$(internal_request GET /api/internal/status "$token" 2>/dev/null || true)"
    if [ -z "$status_json" ]; then
      warn "Cannot read drain status; continuing with activation."
      return 0
    fi
    active="$(printf '%s' "$status_json" | sed -n 's/.*"activeMatches":\([0-9][0-9]*\).*/\1/p' | head -n 1)"
    active="${active:-1}"
    if [ "$active" = "0" ]; then
      log "All active matches finished; drain complete."
      return 0
    fi
    if [ "$(date +%s)" -ge "$deadline" ]; then
      warn "Drain timeout (${timeout}s) reached with ${active} active match(es); the restart will end those matches."
      return 0
    fi
    sleep "$DRAIN_POLL_SECONDS"
  done
}

print_service_logs() {
  if [ "$TEST_MODE" = "1" ]; then return 0; fi
  echo "--- systemctl status ${SERVICE} ---" >&2
  "$SYSTEMCTL_CMD" status "$SERVICE" --no-pager -l >&2 || true
  echo "--- last log lines ---" >&2
  journalctl -u "$SERVICE" -n 80 --no-pager >&2 || true
  detect_domain
  if [ -n "$DOMAIN" ]; then
    echo "--- last caddy lines ---" >&2
    journalctl -u caddy -n 20 --no-pager >&2 || true
  fi
}

restart_and_check() {
  local sha="$1"
  "$SYSTEMCTL_CMD" restart "$SERVICE" || return 1
  wait_local_health "$sha" || return 1
  if [ -n "$DOMAIN" ] && [ "${TN_SKIP_PUBLIC_CHECK:-0}" != "1" ]; then
    wait_https_health "$sha" || return 1
  fi
  if [ -L "$CURRENT_LINK" ] && [ -n "$sha" ]; then
    [ "$(current_sha || true)" = "$sha" ] || return 1
  fi
  return 0
}

# Deploy an already committed SHA as an isolated release, drain, switch the
# symlink atomically, restart and verify. If health checks fail, restore the
# previous symlink and restart it without reinstalling dependencies.
# Return codes: 0 success, 1 failure, 75 deferred by resource preflight.
deploy_release() {
  local sha="$1" tag="${2:-}" mode="${3:-manual}"
  local old_sha old_prev
  if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    warn "Invalid commit SHA: ${sha}"
    return 1
  fi
  old_sha="$(current_sha || true)"
  old_prev="$(link_sha "$PREVIOUS_LINK" || true)"
  if [ "$old_sha" = "$sha" ]; then
    log "Release ${sha} is already active; nothing to switch."
    state_set LAST_OK_SHA "$sha"
    if [ -n "$tag" ]; then state_set LAST_OK_TAG "$tag"; else state_set LAST_OK_TAG "$(tag_for_sha "$sha" || true)"; fi
    return 0
  fi
  if ! preflight_deploy_resources; then
    warn "Deployment deferred: resource pressure. Nothing was changed."
    return 75
  fi
  if ! build_release "$sha"; then
    state_set LAST_FAILED_TAG "$tag"
    state_set LAST_FAILED_SHA "$sha"
    record_history "failed" "$sha" "$tag" "$mode"
    return 1
  fi
  drain_service || true
  if [ -n "$old_sha" ] && release_ready "$old_sha"; then
    log "Activating release ${sha} (previous: ${old_sha})"
    if ! switch_release "$sha" "$old_sha"; then
      warn "Could not switch the current symlink to ${sha}."
      state_set LAST_FAILED_TAG "$tag"
      state_set LAST_FAILED_SHA "$sha"
      record_history "failed" "$sha" "$tag" "$mode"
      return 1
    fi
  else
    log "Activating first release ${sha}"
    if ! set_symlink "$CURRENT_LINK" "$sha"; then
      warn "Could not create the current symlink for ${sha}."
      state_set LAST_FAILED_TAG "$tag"
      state_set LAST_FAILED_SHA "$sha"
      record_history "failed" "$sha" "$tag" "$mode"
      return 1
    fi
  fi
  if ! restart_and_check "$sha"; then
    warn "Release ${sha} failed health checks."
    print_service_logs
    if [ -n "$old_sha" ] && release_ready "$old_sha"; then
      warn "Restoring previous release ${old_sha} without reinstalling dependencies"
      set_symlink "$CURRENT_LINK" "$old_sha" || true
      if [ -n "$old_prev" ]; then set_symlink "$PREVIOUS_LINK" "$old_prev" || true; else rm -f "$PREVIOUS_LINK"; fi
      if restart_and_check "$old_sha"; then
        warn "Previous release ${old_sha} is active and healthy again."
      else
        print_service_logs
        warn "Previous release ${old_sha} did not pass health checks after rollback."
      fi
    else
      rm -f "$CURRENT_LINK" || true
    fi
    state_set LAST_FAILED_TAG "$tag"
    state_set LAST_FAILED_SHA "$sha"
    record_history "failed" "$sha" "$tag" "$mode"
    if [ "$sha" != "${old_sha:-}" ]; then rm -rf "${RELEASES_DIR:?}/${sha}" 2>/dev/null || true; fi
    return 1
  fi
  log "Release ${sha} is healthy."
  record_history "success" "$sha" "$tag" "$mode"
  state_set LAST_OK_SHA "$sha"
  if [ -n "$tag" ]; then state_set LAST_OK_TAG "$tag"; else state_set LAST_OK_TAG "$(tag_for_sha "$sha" || true)"; fi
  state_clear LAST_FAILED_TAG
  state_clear LAST_FAILED_SHA
  state_clear BLOCKED_TAG
  state_clear BLOCKED_SHA
  state_clear LAST_DEFERRED_TAG
  state_clear LAST_DEFERRED_AT
  prune_releases
  return 0
}

# ---------- Caddy internal endpoint protection ----------
caddy_has_internal_protection() {
  local file="$1"
  [ -f "$file" ] || return 1
  grep -Eq '^[[:space:]]*(@[A-Za-z0-9_-]+[[:space:]]+path[[:space:]]+/api/internal([*[:space:]]|$)|handle[[:space:]]+/api/internal)' "$file"
}

# Insert a 404 responder for /api/internal and /api/internal/* before the
# reverse_proxy line of the site block for the domain. Writes to out and
# returns non-zero if the site or proxy line cannot be found safely. The
# caller must validate with `caddy validate` before replacing the live file.
merge_caddy_internal_protection() {
  local src="$1" out="$2" domain="${3:-$DOMAIN}"
  [ -n "$domain" ] || return 2
  awk -v domain="$domain" '
    function brace_delta(line,   tmp, opens, closes) {
      sub(/#.*/, "", line)
      tmp = line; opens = gsub(/\{/, "{", tmp)
      tmp = line; closes = gsub(/\}/, "}", tmp)
      return opens - closes
    }
    BEGIN { in_site = 0; depth = 0; done = 0; found_site = 0 }
    {
      line = $0
      if (depth == 0 && line !~ /^[ \t]*#/ && line ~ /^[^ \t]/ && index(line, "{") > 0) {
        addr = line
        sub(/\{.*/, "", addr)
        n = split(addr, parts, /[ \t,]+/)
        for (i = 1; i <= n; i++) {
          if (parts[i] == domain) { in_site = 1; found_site = 1; break }
        }
      }
      if (in_site && depth == 1 && !done && line ~ /^[ \t]*reverse_proxy[ \t]+(127\.0\.0\.1|localhost):8787([ \t{]|$)/) {
        match(line, /^[ \t]*/)
        indent = substr(line, RSTART, RLENGTH)
        print indent "@internal path /api/internal /api/internal/*"
        print indent "respond @internal 404"
        done = 1
      }
      print line
      depth += brace_delta(line)
      if (depth < 0) depth = 0
      if (in_site && depth == 0) in_site = 0
    }
    END { if (!found_site || !done) exit 3 }
  ' "$src" > "$out"
}
