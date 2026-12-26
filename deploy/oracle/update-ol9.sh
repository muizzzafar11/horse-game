#!/usr/bin/env bash
# Backward-compatible wrapper: update TRUST NOBODY from the configured branch.
# It now uses the approved-release policy in release-ol9.sh (isolated release,
# drain, atomic symlink switch, health check, automatic rollback on failure).
# Manual deployments follow the same approval policy as automatic deployments:
# the branch tip must carry an annotated release-YYYYMMDD-HHMMSS tag.
# Extra arguments are passed to release-ol9.sh (for example --no-fetch, --retry,
# --tag TAG, --commit SHA, --emergency-override --reason '...').
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/oracle/common-ol9.sh
source "$SCRIPT_DIR/common-ol9.sh"
guard_trusted_execution "$0"
exec bash "${SCRIPT_DIR}/release-ol9.sh" --ref "origin/${BRANCH}" "$@"
