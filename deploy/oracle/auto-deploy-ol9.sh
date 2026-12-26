#!/usr/bin/env bash
# TRUST NOBODY Oracle Linux 9: pull-based automatic deployment of approved releases.
# Run by trust-nobody-autodeploy.service from the root-owned trusted bundle
# (/usr/local/lib/trust-nobody-deploy/auto-deploy-ol9.sh). It is never executed
# from the deployment-user-writable repository.
#
# It checks the public git remote for annotated release-* tags, refuses tags
# that were replaced or redirected, verifies that a tag is on the configured
# branch and newer than the active release, then deploys it with the same
# isolated release, drain, switch, health check and rollback logic.
# No GitHub credentials are stored on the server and no SSH access is opened to
# GitHub Actions. The server only performs an outgoing git fetch as the
# deployment user.
#
# Usage: auto-deploy-ol9.sh [--retry]
#   --retry   Clear failed/blocked markers to retry the newest approved release
# Exit codes: 0 nothing to do / deployed / deferred by resource pressure / disabled,
#             1 fetch, authorization, tag-integrity or deployment failed.
set -Eeuo pipefail
umask 022
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/oracle/common-ol9.sh
source "$SCRIPT_DIR/common-ol9.sh"

usage() {
  cat <<'EOF'
Usage: sudo auto-deploy-ol9.sh [--retry]

Checks origin for approved annotated release-YYYYMMDD-HHMMSS tags and deploys
the newest eligible one. Controlled by /etc/trust-nobody-autodeploy.conf:
  AUTO_DEPLOY_ENABLED=true|false
  AUTO_DEPLOY_INTERVAL=5min
  DRAIN_TIMEOUT_SECONDS=180
  DEPLOY_MIN_FREE_MB=512
  DEPLOY_MIN_AVAILABLE_MB=192
  DEPLOY_MIN_SWAP_FREE_MB=96
  DEPLOY_MAX_LOAD_PER_CPU=2.0
--retry clears the failed/blocked release markers and tries again.
EOF
}

RETRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --retry) RETRY=1; shift ;;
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

if [ ! -d "$REPO_DIR/.git" ]; then die "Repository not found at $REPO_DIR."; fi
if [ ! -f "$ENV_FILE" ]; then die "Environment file not found: $ENV_FILE."; fi
if [ ! -f "$AUTO_DEPLOY_CONF" ]; then warn "Config ${AUTO_DEPLOY_CONF} is missing; using defaults (enabled, 5min, 180s drain)."; fi

if ! auto_deploy_enabled; then
  log "Automatic deployment is disabled (AUTO_DEPLOY_ENABLED in ${AUTO_DEPLOY_CONF})."
  exit 0
fi

if [ "$RETRY" -eq 1 ]; then
  log "Clearing failed/blocked release markers (explicit retry)"
  state_clear LAST_FAILED_TAG
  state_clear LAST_FAILED_SHA
  state_clear BLOCKED_TAG
  state_clear BLOCKED_SHA
  state_clear LAST_ATTEMPT_TAG
fi

if repo_is_shallow; then
  die "Repository is a shallow clone; tag ancestry checks are unreliable. Run: sudo -u ${DEPLOY_USER} git -C ${REPO_DIR} fetch --unshallow origin"
fi

log "Checking origin for approved releases"
fetch_origin || die "git fetch failed. The server needs outgoing HTTPS access to GitHub; no new release was deployed."
state_set LAST_CHECK "$(now_utc)"

if ! verify_release_tags; then
  state_set TAG_INTEGRITY_FAILED "1"
  die "Release authorization failed: a release tag is not annotated or was replaced/redirected. Refusing automatic deployment."
fi
state_clear TAG_INTEGRITY_FAILED

candidate="$(select_approved_release || true)"
if [ -z "$candidate" ]; then
  log "No newer approved release found. Active release: $(current_sha || echo none)"
  exit 0
fi
tag="${candidate%%$'\t'*}"
sha="${candidate#*$'\t'}"
state_set LAST_ATTEMPT_TAG "$tag"

log "Approved release found: ${tag} (${sha})"
set +e
deploy_release "$sha" "$tag" "auto"
DEPLOY_RC=$?
set -e
if [ "$DEPLOY_RC" -eq 0 ]; then
  log "Automatic deployment of ${tag} finished."
  exit 0
elif [ "$DEPLOY_RC" -eq 75 ]; then
  state_set LAST_DEFERRED_TAG "$tag"
  state_set LAST_DEFERRED_AT "$(now_utc)"
  record_history "deferred" "$sha" "$tag" "auto"
  log "Automatic deployment of ${tag} deferred by the pre-deployment resource check; it will be retried on the next timer run."
  exit 0
fi
warn "Automatic deployment of ${tag} failed. The release is marked failed and will not be retried automatically until a newer release supersedes it or an operator runs auto-deploy-ol9.sh --retry (or release-ol9.sh --retry)."
exit 1
