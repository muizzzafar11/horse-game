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
#   /etc/trust-nobody.env                  root:root 600 runtime environment
#   /etc/trust-nobody-autodeploy.conf      root-controlled auto-deploy settings
#
# Every path can be overridden with TN_* variables for the local test harness.
# shellcheck shell=bash

# Configuration variables are also read by the scripts that source this library.
# shellcheck disable=SC2034
APP_ROOT="${TN_APP_ROOT:-/opt/trust-nobody}"
REPO_DIR="${TN_REPOSITORY_DIR:-$APP_ROOT/repository}"
RELEASES_DIR="${TN_RELEASES_DIR:-$APP_ROOT/releases}"
CURRENT_LINK="${TN_CURRENT_LINK:-$APP_ROOT/current}"
PREVIOUS_LINK="${TN_PREVIOUS_LINK:-$APP_ROOT/previous}"
SHARED_DIR="${TN_SHARED_DIR:-$APP_ROOT/shared}"
ENV_FILE="${TN_ENV_FILE:-/etc/trust-nobody.env}"
AUTO_DEPLOY_CONF="${TN_AUTO_DEPLOY_CONF:-/etc/trust-nobody-autodeploy.conf}"
CA_FILE="${TN_CA_FILE:-/etc/trust-nobody-ca.crt}"
CADDYFILE="${TN_CADDYFILE:-/etc/caddy/Caddyfile}"
SYSTEMD_DIR="${TN_SYSTEMD_DIR:-/etc/systemd/system}"
STATE_DIR="${TN_STATE_DIR:-/var/lib/trust-nobody}"
STATE_FILE="${TN_STATE_FILE:-$STATE_DIR/auto-deploy.state}"
HISTORY_FILE="${TN_HISTORY_FILE:-$SHARED_DIR/deploy-history.log}"
LOCK_FILE="${TN_LOCK_FILE:-/run/lock/trust-nobody-deploy.lock}"
NPM_CACHE_DIR="${TN_NPM_CACHE_DIR:-/var/cache/trust-nobody/npm}"
BRANCH="${TN_BRANCH:-trust-nobody}"
SERVICE="trust-nobody"
APP_USER="trustnobody"
GAME_PORT="${TN_GAME_PORT:-8787}"
GAME_HOST="${TN_GAME_HOST:-127.0.0.1}"
KEEP_RELEASES="${TN_KEEP_RELEASES:-3}"
MIN_FREE_MB="${TN_MIN_FREE_MB:-512}"
HEALTH_RETRIES="${TN_HEALTH_RETRIES:-45}"
HEALTH_SLEEP="${TN_HEALTH_SLEEP:-1}"
HTTPS_RETRIES="${TN_HTTPS_RETRIES:-20}"
HTTPS_SLEEP="${TN_HTTPS_SLEEP:-2}"
DRAIN_POLL_SECONDS="${TN_DRAIN_POLL_SECONDS:-2}"
TEST_MODE="${TN_TEST_MODE:-0}"
SYSTEMCTL_CMD="${TN_SYSTEMCTL:-systemctl}"
CURL_CMD="${TN_CURL:-curl}"
NPM_CMD="${TN_NPM:-npm}"
GIT_CMD="${TN_GIT:-git}"
NODE_CMD="${TN_NODE:-node}"
TAR_CMD="${TN_TAR:-tar}"
RSYNC_CMD="${TN_RSYNC:-rsync}"
DATE_CMD="${TN_DATE:-date}"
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

# ---------- locking (atomic mkdir lock with stale-PID recovery) ----------
acquire_lock() {
  local lock_dir="${LOCK_FILE}.d" pid
  mkdir -p "$(dirname "$LOCK_FILE")" 2>/dev/null || true
  if mkdir "$lock_dir" 2>/dev/null; then
    printf '%s\n' "$$" > "$lock_dir/pid"
    LOCK_HELD=1
    return 0
  fi
  if [ -f "$lock_dir/pid" ]; then
    pid="$(cat "$lock_dir/pid" 2>/dev/null || true)"
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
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
  if [ -n "${TN_DEPLOY_USER:-}" ]; then DEPLOY_USER="$TN_DEPLOY_USER"; fi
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

as_deploy() {
  if [ "$TEST_MODE" = "1" ]; then
    env HOME="$DEPLOY_HOME" NPM_CONFIG_CACHE="$NPM_CACHE_DIR" "$@"
  else
    runuser -u "$DEPLOY_USER" -- env HOME="$DEPLOY_HOME" PATH="/usr/local/bin:/usr/bin:/usr/sbin:/bin" \
      USER="$DEPLOY_USER" LOGNAME="$DEPLOY_USER" NPM_CONFIG_CACHE="$NPM_CACHE_DIR" "$@"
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
  if command -v node >/dev/null 2>&1; then
    node -e "require('node:fs').renameSync(process.argv[1], process.argv[2])" "$src" "$dst" && return 0
  fi
  mv -f "$src" "$dst"
}

set_symlink() {
  local link="$1" sha="$2" tmp
  if [ -z "$sha" ]; then rm -f "$link"; return 0; fi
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
  local avail_mb
  avail_mb="$(df -Pk "$RELEASES_DIR" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')"
  [ -n "$avail_mb" ] || return 0
  if [ "$avail_mb" -lt "$MIN_FREE_MB" ]; then
    warn "Low disk space (${avail_mb} MiB free). Pruning old releases first."
    prune_releases
    avail_mb="$(df -Pk "$RELEASES_DIR" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')"
    if [ -n "$avail_mb" ] && [ "$avail_mb" -lt "$MIN_FREE_MB" ]; then
      warn "Not enough free disk space (${avail_mb} MiB free, need ${MIN_FREE_MB} MiB)."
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
      [ "$status" = "success" ] || continue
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
  # The current and previous symlinks must stay valid.
  if [ -n "$cur" ] && [ ! -d "$RELEASES_DIR/$cur" ]; then warn "Active release directory is missing: $cur"; fi
  if [ -n "$prev" ] && [ ! -d "$RELEASES_DIR/$prev" ]; then rm -f "$PREVIOUS_LINK"; fi
}

install_build_tools_if_missing() {
  local missing=() spec c pkg
  if [ "$TEST_MODE" = "1" ]; then return 1; fi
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

# Prepare an isolated release directory from a committed git SHA. No files in
# the repository working tree or the active release are modified.
build_release() {
  local sha="$1" dir tmp flags ok retried
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { warn "Invalid release commit: ${sha}"; return 1; }
  dir="$RELEASES_DIR/$sha"
  [ -d "$REPO_DIR/.git" ] || { warn "Git repository not found at $REPO_DIR"; return 1; }
  if release_ready "$sha"; then
    log "Release ${sha} is already prepared; skipping dependency installation"
    return 0
  fi
  ensure_disk_space || return 1
  log "Preparing release ${sha} in an isolated directory"
  tmp="${RELEASES_DIR}/.build-${sha}-$$"
  rm -rf "$tmp"
  mkdir -p "$tmp"
  if ! "$GIT_CMD" -C "$REPO_DIR" archive "$sha" | "$TAR_CMD" -x -C "$tmp"; then
    warn "git archive failed for ${sha}"
    rm -rf "$tmp"
    return 1
  fi
  if [ ! -f "$tmp/package.json" ] || [ ! -f "$tmp/package-lock.json" ]; then
    warn "Release archive for ${sha} is missing package.json or package-lock.json"
    rm -rf "$tmp"
    return 1
  fi
  own_deploy_path "$tmp"
  ensure_npm_cache
  flags=(--omit=dev)
  if ! PKG_JSON="$tmp/package.json" "$NODE_CMD" -e "const p=require(process.env.PKG_JSON); process.exit(p.dependencies && p.dependencies.tsx ? 0 : 1)"; then
    warn "Commit ${sha} lists tsx as a devDependency; using --include=dev as a compatibility fallback."
    flags=(--include=dev)
  fi
  ok=0
  retried=0
  while [ "$ok" -eq 0 ]; do
    if ( cd "$tmp" && as_deploy env NODE_OPTIONS="--max-old-space-size=256" "$NPM_CMD" ci "${flags[@]}" --no-audit --no-fund --prefer-offline ); then
      ok=1
      break
    fi
    if [ "$retried" -eq 0 ] && install_build_tools_if_missing; then
      retried=1
      continue
    fi
    warn "npm ci failed for release ${sha}"
    rm -rf "$tmp"
    return 1
  done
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
  "$GIT_CMD" -C "$REPO_DIR" tag --points-at "$sha" --list 'release-*' 2>/dev/null \
    | grep -E '^release-[0-9]{8}-[0-9]{6}$' | sort -r | head -n 1
}

newest_release_tag() {
  [ -d "$REPO_DIR/.git" ] || return 1
  "$GIT_CMD" -C "$REPO_DIR" tag -l 'release-*' 2>/dev/null \
    | grep -E '^release-[0-9]{8}-[0-9]{6}$' | sort -r | head -n 1
}

repo_is_shallow() {
  [ "$("$GIT_CMD" -C "$REPO_DIR" rev-parse --is-shallow-repository 2>/dev/null || echo false)" = "true" ]
}

fetch_origin() {
  as_deploy env GIT_TERMINAL_PROMPT=0 "$GIT_CMD" -C "$REPO_DIR" fetch --prune --prune-tags --tags origin
}

fetch_branch() {
  as_deploy env GIT_TERMINAL_PROMPT=0 "$GIT_CMD" -C "$REPO_DIR" fetch --prune --tags origin \
    "+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}"
}

# Print "tag<TAB>sha" for the newest approved release that may be deployed, or
# nothing. An approved release is a release-YYYYMMDD-HHMMSS tag created by the
# release workflow (which requires CI success and environment approval), whose
# commit is on origin/BRANCH and is a descendant of the active release.
# A failed deploy or a manual rollback sets a floor tag: only strictly newer
# tags are automatic candidates until an explicit retry clears the markers.
select_approved_release() {
  local tag sha branch_sha floor failed_tag blocked_tag failed_sha blocked_sha current
  branch_sha="$("$GIT_CMD" -C "$REPO_DIR" rev-parse --verify "origin/${BRANCH}^{commit}" 2>/dev/null || true)"
  [ -n "$branch_sha" ] || return 1
  failed_tag="$(state_get LAST_FAILED_TAG || true)"
  blocked_tag="$(state_get BLOCKED_TAG || true)"
  failed_sha="$(state_get LAST_FAILED_SHA || true)"
  blocked_sha="$(state_get BLOCKED_SHA || true)"
  current="$(current_sha || true)"
  floor="$(printf '%s\n%s\n' "$failed_tag" "$blocked_tag" | sort | tail -n 1)"
  while IFS= read -r tag; do
    [ -n "$tag" ] || continue
    if [ -n "$floor" ] && ! [[ "$tag" > "$floor" ]]; then
      break
    fi
    sha="$("$GIT_CMD" -C "$REPO_DIR" rev-list -n 1 "$tag" 2>/dev/null || true)"
    [ -n "$sha" ] || continue
    if [ "$sha" = "$failed_sha" ] || [ "$sha" = "$blocked_sha" ]; then continue; fi
    if ! "$GIT_CMD" -C "$REPO_DIR" merge-base --is-ancestor "$sha" "$branch_sha" 2>/dev/null; then
      warn "Skipping tag ${tag}: commit is not on origin/${BRANCH}."
      continue
    fi
    if [ "$sha" = "$current" ]; then continue; fi
    if [ -n "$current" ] && "$GIT_CMD" -C "$REPO_DIR" cat-file -e "${current}^{commit}" 2>/dev/null; then
      if ! "$GIT_CMD" -C "$REPO_DIR" merge-base --is-ancestor "$current" "$sha" 2>/dev/null; then
        warn "Skipping tag ${tag}: it is not newer than the active release commit."
        continue
      fi
    fi
    printf '%s\t%s\n' "$tag" "$sha"
    return 0
  done < <("$GIT_CMD" -C "$REPO_DIR" tag -l 'release-*' 2>/dev/null | grep -E '^release-[0-9]{8}-[0-9]{6}$' | sort -r)
  return 1
}

# ---------- health and draining ----------
wait_local_health() {
  local _
  for _ in $(seq 1 "$HEALTH_RETRIES"); do
    if "$CURL_CMD" -fsS --max-time 3 "http://127.0.0.1:${GAME_PORT}/api/health" >/dev/null 2>&1; then return 0; fi
    [ "$HEALTH_SLEEP" = "0" ] || sleep "$HEALTH_SLEEP"
  done
  return 1
}

wait_https_health() {
  local _
  detect_domain
  [ -n "$DOMAIN" ] || return 0
  for _ in $(seq 1 "$HTTPS_RETRIES"); do
    if "$CURL_CMD" -fsS --max-time 6 "https://${DOMAIN}/api/health" >/dev/null 2>&1; then return 0; fi
    [ "$HTTPS_SLEEP" = "0" ] || sleep "$HTTPS_SLEEP"
  done
  return 1
}

internal_request() {
  local method="$1" path="$2" token="$3" cfg rc out
  cfg="$(umask 077; mktemp "${TMPDIR:-/tmp}/tn-deploy-curl.XXXXXX")"
  printf 'header = "x-deploy-token: %s"\n' "$token" > "$cfg"
  if [ "$method" = "GET" ]; then
    out="$("$CURL_CMD" -fsS --max-time 5 --config "$cfg" "http://127.0.0.1:${GAME_PORT}${path}")"
    rc=$?
  else
    out="$("$CURL_CMD" -fsS --max-time 5 --config "$cfg" -X "$method" -H 'content-type: application/json' -d '{}' "http://127.0.0.1:${GAME_PORT}${path}")"
    rc=$?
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
  wait_local_health || return 1
  if [ -n "$DOMAIN" ] && [ "${TN_SKIP_PUBLIC_CHECK:-0}" != "1" ]; then
    wait_https_health || return 1
  fi
  if [ -L "$CURRENT_LINK" ] && [ -n "$sha" ]; then
    [ "$(current_sha || true)" = "$sha" ] || return 1
  fi
  return 0
}

# Deploy an already committed SHA as an isolated release, drain, switch the
# symlink atomically, restart and verify. If health checks fail, restore the
# previous symlink and restart it without reinstalling dependencies.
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
  prune_releases
  return 0
}
