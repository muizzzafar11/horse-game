#!/usr/bin/env bash
# Backward-compatible wrapper: update TRUST NOBODY from the configured branch.
# It now uses the versioned release flow in release-ol9.sh (isolated release,
# drain, atomic symlink switch, health check, automatic rollback on failure).
# Extra arguments are passed to release-ol9.sh (for example --no-fetch, --retry,
# --tag TAG, --commit SHA).
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/release-ol9.sh" --ref "origin/${TN_BRANCH:-trust-nobody}" "$@"
