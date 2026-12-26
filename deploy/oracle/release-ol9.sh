#!/usr/bin/env bash
# TRUST NOBODY Oracle Linux 9: manually deploy a commit as an isolated release.
# Usage:
#   sudo ./release-ol9.sh [--ref REF] [--commit SHA] [--tag TAG] [--no-fetch] [--retry]
# Default ref: origin/<branch> (branch from TN_BRANCH, default trust-nobody).
# The running release is never modified. The new release is built and checked
# first, then activated by an atomic symlink switch and verified; on failure the
# previous release is restored automatically.
set -Eeuo pipefail
umask 022
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/oracle/common-ol9.sh
source "$SCRIPT_DIR/common-ol9.sh"

usage() {
  cat <<'EOF'
Usage: sudo ./release-ol9.sh [OPTIONS]

Build and activate a committed release from the local git repository.

Options:
  --ref REF        Deploy this ref after fetching (default: origin/<branch>)
  --commit SHA     Deploy this commit SHA (fetch first unless --no-fetch)
  --tag TAG        Deploy the commit pointed to by this tag
  --no-fetch       Do not run git fetch
  --retry          Clear failed/blocked auto-deploy markers before deploying
  -h, --help       Show this help

Deployment uses the shared lock, drains active matches, switches /opt/trust-nobody/current
atomically, restarts the service and verifies health. On failure the previous
release is restored without reinstalling dependencies.
EOF
}

REF="origin/${BRANCH}"
COMMIT=""
TAG=""
DO_FETCH=1
RETRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) [ $# -ge 2 ] || die "--ref needs a value"; REF="$2"; shift 2 ;;
    --commit) [ $# -ge 2 ] || die "--commit needs a value"; COMMIT="$2"; shift 2 ;;
    --tag) [ $# -ge 2 ] || die "--tag needs a value"; TAG="$2"; shift 2 ;;
    --no-fetch) DO_FETCH=0; shift ;;
    --retry) RETRY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "Unknown argument: $1" ;;
  esac
done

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

dirty="$(as_deploy "$GIT_CMD" -C "$REPO_DIR" status --porcelain 2>/dev/null | head -n 5 || true)"
if [ -n "$dirty" ]; then
  warn "The git checkout has uncommitted changes; they are never deployed. Releases use committed commits only."
fi

if [ "$DO_FETCH" -eq 1 ]; then
  log "Fetching origin"
  fetch_branch || die "git fetch failed. Check that ${DEPLOY_USER} can read ${REPO_DIR}/.git and reach GitHub."
fi

TARGET=""
if [ -n "$TAG" ]; then
  TARGET="$("$GIT_CMD" -C "$REPO_DIR" rev-parse --verify "refs/tags/${TAG}^{commit}" 2>/dev/null || true)"
  [ -n "$TARGET" ] || die "Tag not found: ${TAG}. Fetch tags or pass --no-fetch after fetching."
elif [ -n "$COMMIT" ]; then
  TARGET="$("$GIT_CMD" -C "$REPO_DIR" rev-parse --verify "${COMMIT}^{commit}" 2>/dev/null || true)"
  [ -n "$TARGET" ] || die "Commit not found: ${COMMIT}"
  TAG="$(tag_for_sha "$TARGET" || true)"
else
  TARGET="$("$GIT_CMD" -C "$REPO_DIR" rev-parse --verify "${REF}^{commit}" 2>/dev/null || true)"
  [ -n "$TARGET" ] || die "Ref not found: ${REF}. Run without --no-fetch to fetch origin/${BRANCH}."
  TAG="$(tag_for_sha "$TARGET" || true)"
fi

log "Target release: ${TARGET}${TAG:+ (${TAG})}"
if deploy_release "$TARGET" "$TAG" "manual"; then
  log "Deployment finished. Active release: $(readlink "$CURRENT_LINK" 2>/dev/null || echo '?')"
  log "Check health and history with: sudo bash ${REPO_DIR}/deploy/oracle/status-ol9.sh"
  exit 0
fi
die "Deployment failed. The previous release was kept or restored. Check history with status-ol9.sh."
