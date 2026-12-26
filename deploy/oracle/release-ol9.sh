#!/usr/bin/env bash
# TRUST NOBODY Oracle Linux 9: manually deploy an approved, CI-validated release.
# Usage:
#   sudo /usr/local/lib/trust-nobody-deploy/release-ol9.sh [OPTIONS]
#
# By default the target commit must carry an annotated release-YYYYMMDD-HHMMSS
# tag created through the GitHub Release workflow (CI success + production
# environment approval) and the commit must be on origin/trust-nobody. Manual
# deployments follow the same approval policy as automatic deployments.
# --emergency-override --reason "..." is the explicit, logged exception.
#
# The running release is never modified. The new release is built and checked
# first, then activated by an atomic symlink switch and verified; on failure the
# previous release is restored automatically. Return code 75 means the
# deployment was deferred by the pre-deployment resource check.
set -Eeuo pipefail
umask 022
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/oracle/common-ol9.sh
source "$SCRIPT_DIR/common-ol9.sh"

usage() {
  cat <<'EOF'
Usage: sudo release-ol9.sh [OPTIONS]

Build and activate an approved release from the local git repository.

Options:
  --ref REF               Deploy REF if its commit has an approved release tag
                          (default: origin/<branch>)
  --commit SHA            Deploy SHA if it has an approved release tag
  --tag TAG               Deploy the approved release-YYYYMMDD-HHMMSS tag
  --no-fetch              Do not run git fetch
  --retry                 Clear failed/blocked auto-deploy markers before deploying
  --emergency-override    Deploy an unapproved ref/commit (explicit, logged)
  --reason TEXT           Required with --emergency-override; recorded in history
  -h, --help              Show this help

Deployment uses the shared lock, drains active matches, switches /opt/trust-nobody/current
atomically, restarts the service and verifies health. On failure the previous
release is restored without reinstalling dependencies. Exit code 75: deferred
because memory, swap, CPU load or disk pressure was too high; nothing changed.
EOF
}

REF="origin/${BRANCH}"
COMMIT=""
TAG=""
DO_FETCH=1
RETRY=0
EMERGENCY=0
REASON=""
SELECT="default"

while [ $# -gt 0 ]; do
  case "$1" in
    --ref) [ $# -ge 2 ] || die "--ref needs a value"; REF="$2"; SELECT="ref"; shift 2 ;;
    --commit) [ $# -ge 2 ] || die "--commit needs a value"; COMMIT="$2"; SELECT="commit"; shift 2 ;;
    --tag) [ $# -ge 2 ] || die "--tag needs a value"; TAG="$2"; SELECT="tag"; shift 2 ;;
    --no-fetch) DO_FETCH=0; shift ;;
    --retry) RETRY=1; shift ;;
    --emergency-override) EMERGENCY=1; shift ;;
    --reason) [ $# -ge 2 ] || die "--reason needs a value"; REASON="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "Unknown argument: $1" ;;
  esac
done

guard_trusted_execution "$0"
require_root
trap release_lock EXIT
acquire_lock
resolve_deploy_user
detect_domain

[ -d "$REPO_DIR/.git" ] || die "Repository not found at $REPO_DIR. Run setup-ol9.sh first."
[ -f "$ENV_FILE" ] || die "Environment file not found: $ENV_FILE. Run setup-ol9.sh first."
[ -f "$SYSTEMD_DIR/${SERVICE}.service" ] || die "Systemd unit not found: $SYSTEMD_DIR/${SERVICE}.service"

if [ "$RETRY" -eq 1 ]; then
  log "Clearing failed/blocked release markers (explicit retry)"
  state_clear LAST_FAILED_TAG
  state_clear LAST_FAILED_SHA
  state_clear BLOCKED_TAG
  state_clear BLOCKED_SHA
fi

dirty="$(git_repo status --porcelain 2>/dev/null | head -n 5 || true)"
if [ -n "$dirty" ]; then
  warn "The git checkout has uncommitted changes; they are never deployed. Releases use committed commits only."
fi

if [ "$DO_FETCH" -eq 1 ]; then
  log "Fetching origin"
  fetch_branch || die "git fetch failed. Check that ${DEPLOY_USER} can read ${REPO_DIR}/.git and reach GitHub."
else
  log "Skipping git fetch (--no-fetch)"
fi

TAG_CHECK=1
if ! verify_release_tags; then
  TAG_CHECK=0
  state_set TAG_INTEGRITY_FAILED "1"
else
  state_clear TAG_INTEGRITY_FAILED
fi

case "$SELECT" in
  tag)
    [[ "$TAG" =~ ^release-[0-9]{8}-[0-9]{6}$ ]] || die "Invalid release tag name: ${TAG}. Approved tags look like release-YYYYMMDD-HHMMSS."
    TAG_INFO="$(remote_tag_info "$TAG" || true)"
    [ -n "$TAG_INFO" ] || die "Tag ${TAG} is missing from the fixed remote or is not an annotated release tag. Refusing deployment."
    TARGET="${TAG_INFO#*$'\t'}"
    git_repo cat-file -e "${TARGET}^{commit}" 2>/dev/null \
      || die "Commit ${TARGET} for tag ${TAG} is not present locally. Run without --no-fetch to fetch it."
    ;;
  commit)
    [[ "$COMMIT" =~ ^[0-9a-fA-F]{7,40}$ ]] || die "--commit expects a 7-40 character hexadecimal commit SHA."
    TARGET="$(git_repo rev-parse --verify "${COMMIT}^{commit}" 2>/dev/null || true)"
    [ -n "$TARGET" ] || die "Commit not found: ${COMMIT}"
    TAG="$(remote_tag_for_commit "$TARGET" || true)"
    ;;
  *)
    case "$REF" in -*) die "Invalid ref: ${REF}" ;; esac
    TARGET="$(git_repo rev-parse --verify "${REF}^{commit}" 2>/dev/null || true)"
    [ -n "$TARGET" ] || die "Ref not found: ${REF}. Run without --no-fetch to fetch origin/${BRANCH}."
    TAG="$(remote_tag_for_commit "$TARGET" || true)"
    ;;
esac

if [ "$SELECT" = "tag" ] && [ "$TAG_CHECK" != "1" ]; then
  die "Release authorization failed: tag integrity check failed. Refusing deployment."
fi
if [ "$EMERGENCY" = "1" ] && [ "$SELECT" = "tag" ]; then
  die "--emergency-override uses --commit or --ref; it cannot deploy a --tag with failed authorization."
fi

if [ "$EMERGENCY" = "1" ]; then
  [ -n "$REASON" ] || die "--emergency-override requires --reason \"why this deployment cannot wait for an approved tag\"."
  REASON="$(printf '%s' "$REASON" | tr '\t\r\n' '   ' | cut -c1-300)"
  REASON="$(trim "$REASON")"
  [ "${#REASON}" -ge 5 ] || die "--reason must contain at least 5 characters."
  if [ "$TAG_CHECK" != "1" ]; then
    warn "Release tag integrity check failed; emergency override continues with explicit commit target and ignores tag information."
    TAG=""
  fi
  MODE="emergency-override"
  record_emergency_override "$TARGET" "${TAG:--}" "$REASON" "$(id -un 2>/dev/null || echo operator)"
  warn "EMERGENCY OVERRIDE: deploying ${TARGET} without the normal approved-tag policy. Reason: ${REASON}"
else
  [ "$TAG_CHECK" = "1" ] || die "Release authorization could not be verified. Refusing manual deployment. Fix the repository/tag problem or use --emergency-override --reason \"...\" (logged)."
  [ -n "$TAG" ] || die "Refusing manual deployment of ${TARGET}: no approved release-YYYYMMDD-HHMMSS tag points to this commit on the fixed remote. Wait for CI, run the Release workflow and approve it; or use --emergency-override --reason \"...\" (logged)."
  TAG_INFO="$(remote_tag_info "$TAG" || true)"
  TAG_SHA="${TAG_INFO#*$'\t'}"
  if [ -z "$TAG_INFO" ] || [ "$TAG_SHA" != "$TARGET" ]; then
    die "Refusing manual deployment: tag ${TAG} does not point to ${TARGET} on the approved remote."
  fi
  git_repo merge-base --is-ancestor "$TARGET" "origin/${BRANCH}" 2>/dev/null \
    || die "Refusing manual deployment: commit ${TARGET} is not on origin/${BRANCH}."
  MODE="manual"
fi

log "Target release: ${TARGET}${TAG:+ (${TAG})} [mode: ${MODE}]"
set +e
deploy_release "$TARGET" "$TAG" "$MODE"
DEPLOY_RC=$?
set -e
if [ "$DEPLOY_RC" -eq 0 ]; then
  log "Deployment finished. Active release: $(readlink "$CURRENT_LINK" 2>/dev/null || echo '?')"
  log "Check health and history with: sudo bash ${TRUSTED_DEPLOY_DIR}/status-ol9.sh"
  exit 0
elif [ "$DEPLOY_RC" -eq 75 ]; then
  warn "Deployment deferred by the pre-deployment resource check. Nothing was changed; try again after load or memory pressure drops."
  exit 75
fi
die "Deployment failed. The previous release was kept or restored. Check history with status-ol9.sh."
