#!/usr/bin/env bash
# TRUST NOBODY Oracle Linux 9: roll back to a previous or specified release.
# Rollback only switches symlinks and restarts the service. Dependencies are not
# reinstalled and database migrations are never reversed automatically.
#
# Exit codes:
#   0  rollback succeeded and health checks passed
#   2  invalid request, no previous/target release, or target is not prepared
#   3  rollback failed health checks; the original release was restored and is healthy
#   4  rollback failed and the original release is not healthy (manual recovery needed)
set -Eeuo pipefail
umask 022
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/oracle/common-ol9.sh
source "$SCRIPT_DIR/common-ol9.sh"

usage() {
  cat <<'EOF'
Usage: sudo /usr/local/lib/trust-nobody-deploy/rollback-ol9.sh [OPTIONS]

Options:
  --to-previous        Roll back to the release recorded in /opt/trust-nobody/previous (default)
  --to-commit SHA      Roll back to a prepared release (full or unique short SHA, or tag)
  --list               List available releases, tags, active/previous and recent history
  -h, --help           Show this help

Exit codes: 0 success, 2 invalid target, 3 rollback failed but original restored,
4 rollback failed and original is not healthy (check logs and status-ol9.sh).
A successful rollback records a blocked auto-deploy marker so the automatic timer
does not immediately redeploy the release that was rolled back.
EOF
}

list_releases() {
  local cur prev tag sha status
  cur="$(current_sha || true)"
  prev="$(link_sha "$PREVIOUS_LINK" || true)"
  echo "Layout: ${APP_ROOT}"
  echo "Current: ${cur:-none}"
  if [ -n "$cur" ]; then
    echo "  subject: $(git_repo log -1 --format='%h %s' "$cur" 2>/dev/null || echo 'unavailable')"
    echo "  tag:     $(tag_for_sha "$cur" 2>/dev/null || echo '-')"
  fi
  echo "Previous: ${prev:-none}"
  echo
  echo "Prepared releases (newest directory first):"
  local any=0
  if [ -d "$RELEASES_DIR" ]; then
    while IFS= read -r sha; do
      [ -d "$RELEASES_DIR/$sha" ] || continue
      any=1
      tag="$(tag_for_sha "$sha" 2>/dev/null || true)"
      status=""
      if [ "$sha" = "$cur" ]; then status=" [current]"; fi
      if [ "$sha" = "$prev" ]; then status="${status} [previous]"; fi
      if ! release_ready "$sha"; then status="${status} [incomplete: dependencies missing]"; fi
      printf '  %s  %-24s  %s%s\n' "$sha" "${tag:--}" "$(git_repo log -1 --format='%cs %s' "$sha" 2>/dev/null || echo 'no git metadata')" "$status"
    done < <(list_release_shas)
  fi
  if [ "$any" -eq 0 ]; then echo "  (none)"; fi
  echo
  echo "Recent deployments (newest last):"
  if [ -f "$HISTORY_FILE" ]; then
    while IFS=$'\t' read -r ts status sha tag mode; do
      printf '  %s  %-14s  %.12s  %-24s %s\n' "$ts" "$status" "$sha" "${tag:--}" "${mode:--}"
    done < <(tail -n 15 "$HISTORY_FILE" 2>/dev/null)
  else
    echo "  (no history yet)"
  fi
}

ACTION="to-previous"
TARGET=""
dir=""
base=""
TARGET_LC=""
while [ $# -gt 0 ]; do
  case "$1" in
    --to-previous) ACTION="to-previous"; shift ;;
    --to-commit) [ $# -ge 2 ] || die "--to-commit needs a SHA or tag"; ACTION="to-commit"; TARGET="$2"; shift 2 ;;
    --list) ACTION="list"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "Unknown argument: $1" ;;
  esac
done

if [ "$ACTION" = "list" ]; then
  resolve_deploy_user
  list_releases
  exit 0
fi

require_root
guard_trusted_execution "$0"
trap release_lock EXIT
acquire_lock
resolve_deploy_user
detect_domain

[ -d "$REPO_DIR/.git" ] || die "Repository not found at $REPO_DIR."
[ -f "$ENV_FILE" ] || die "Environment file not found: $ENV_FILE"

cur="$(current_sha || true)"
[ -n "$cur" ] || die "No active release found at $CURRENT_LINK."
old_prev="$(link_sha "$PREVIOUS_LINK" || true)"

target=""
if [ "$ACTION" = "to-previous" ]; then
  target="$old_prev"
  [ -n "$target" ] || die "No previous release is recorded. Use '$0 --list' or --to-commit."
else
  # Accept a full or short commit SHA, a tag, or a directory name in releases/.
  if [[ "$TARGET" =~ ^[0-9a-f]{40}$ ]] && [ -d "$RELEASES_DIR/$TARGET" ]; then
    target="$TARGET"
  else
    target="$(git_repo rev-parse --verify "${TARGET}^{commit}" 2>/dev/null || true)"
    if [ -z "$target" ]; then
      TARGET_LC="$(printf '%s' "$TARGET" | tr 'A-F' 'a-f')"
      if [[ "$TARGET_LC" =~ ^[0-9a-f]{4,40}$ ]]; then
        for dir in "$RELEASES_DIR"/*; do
          [ -d "$dir" ] || continue
          base="$(basename "$dir")"
          case "$base" in "$TARGET_LC"*) target="$base"; break ;; esac
        done
      fi
    fi
  fi
  [ -n "$target" ] || die "Release target not found: ${TARGET}. Use '$0 --list'."
fi

if [ "$target" = "$cur" ]; then
  die "Release ${target} is already active. Nothing to do."
fi
if ! release_ready "$target"; then
  die "Release ${target} is not fully prepared (missing node_modules/tsx). Rollback never installs dependencies; build it first or pick another release."
fi

from_tag="$(tag_for_sha "$cur" || true)"
target_tag="$(tag_for_sha "$target" || true)"
if [ -z "$from_tag" ]; then from_tag="$(newest_release_tag || true)"; fi

drain_service || true

log "Rolling back from ${cur}${from_tag:+ (${from_tag})} to ${target}${target_tag:+ (${target_tag})}"
set_symlink "$CURRENT_LINK" "$target" || die "Could not switch current symlink to ${target}."
set_symlink "$PREVIOUS_LINK" "$cur" || true

if restart_and_check "$target"; then
  log "Rollback complete and healthy. Active release: ${target}"
  record_history "rollback" "$target" "${target_tag:--}" "manual"
  state_set LAST_OK_SHA "$target"
  state_set LAST_OK_TAG "$target_tag"
  # Prevent the auto-deploy timer from immediately redeploying the rolled-back release.
  state_set BLOCKED_TAG "$from_tag"
  state_set BLOCKED_SHA "$cur"
  exit 0
fi

warn "Rollback to ${target} failed health checks."
print_service_logs
warn "Recovering: restoring the original release ${cur}"
record_history "rollback-failed" "$target" "${target_tag:--}" "manual"
set_symlink "$CURRENT_LINK" "$cur" || warn "Could not restore current symlink to ${cur}!"
if [ -n "$old_prev" ]; then set_symlink "$PREVIOUS_LINK" "$old_prev" || warn "Could not restore previous symlink to ${old_prev}!"; else rm -f "$PREVIOUS_LINK" || true; fi
if restart_and_check "$cur"; then
  warn "Original release ${cur} is restored and healthy. The rollback did not complete; check the release and logs before retrying."
  exit 3
fi
print_service_logs
warn "CRITICAL: original release ${cur} is not healthy after recovery. Check logs and systemctl status ${SERVICE} immediately."
exit 4
