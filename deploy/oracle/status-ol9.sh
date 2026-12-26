#!/usr/bin/env bash
# TRUST NOBODY Oracle Linux 9: read-only status for the active release, history,
# auto-deploy state, systemd service and health endpoints.
# Usage: sudo bash /opt/trust-nobody/repository/deploy/oracle/status-ol9.sh
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/oracle/common-ol9.sh
source "$SCRIPT_DIR/common-ol9.sh"

resolve_deploy_user
detect_domain
cur="$(current_sha || true)"
prev="$(link_sha "$PREVIOUS_LINK" || true)"
service_state="unknown"
local_health="FAIL"
public_health="not checked"

echo "=== TRUST NOBODY status ==="
echo "Time: $(now_utc)"
echo "Layout: ${APP_ROOT}"
echo "Active release (current): ${cur:-none}"
if [ -L "$CURRENT_LINK" ]; then echo "  symlink: $(readlink "$CURRENT_LINK")"; fi
if [ -n "$cur" ]; then
  echo "  git tag: $(tag_for_sha "$cur" 2>/dev/null || true)"
  echo "  subject: $(git_repo log -1 --format='%h %s' "$cur" 2>/dev/null || echo unavailable)"
  echo "  release dir ready: $(release_ready "$cur" && echo yes || echo no)"
fi
echo "Previous release: ${prev:-none}"

echo
echo "--- Prepared releases ---"
found=0
if [ -d "$RELEASES_DIR" ]; then
  while IFS= read -r sha; do
    [ -n "$sha" ] || continue
    found=1
    tag="$(tag_for_sha "$sha" 2>/dev/null || true)"
    mark=""
    [ "$sha" = "$cur" ] && mark=" [current]"
    [ "$sha" = "$prev" ] && mark="${mark} [previous]"
    printf '  %s  %-24s%s\n' "$sha" "${tag:--}" "$mark"
  done < <(list_release_shas)
fi
[ "$found" -eq 1 ] || echo "  (none)"

echo
echo "--- Deployment history (last 10) ---"
if [ -f "$HISTORY_FILE" ]; then
  while IFS=$'\t' read -r ts status sha tag mode; do
    printf '  %s  %-15s  %.12s  %-24s %s\n' "$ts" "$status" "$sha" "${tag:--}" "${mode:--}"
  done < <(tail -n 10 "$HISTORY_FILE" 2>/dev/null)
else
  echo "  (no history yet)"
fi

echo
echo "--- Auto-deploy ---"
if [ -f "$AUTO_DEPLOY_CONF" ]; then
  echo "  config: ${AUTO_DEPLOY_CONF}"
  echo "  AUTO_DEPLOY_ENABLED=$(conf_get AUTO_DEPLOY_ENABLED || true)"
  echo "  AUTO_DEPLOY_INTERVAL=$(conf_get AUTO_DEPLOY_INTERVAL || true)"
  echo "  DRAIN_TIMEOUT_SECONDS=$(conf_get DRAIN_TIMEOUT_SECONDS || true)"
else
  echo "  config: ${AUTO_DEPLOY_CONF} (missing; defaults apply)"
fi
if [ "$TEST_MODE" != "1" ] && command -v systemctl >/dev/null 2>&1; then
  echo "  timer enabled: $(systemctl is-enabled trust-nobody-autodeploy.timer 2>/dev/null || true)"
  echo "  timer active:  $(systemctl is-active trust-nobody-autodeploy.timer 2>/dev/null || true)"
  echo "  NEXT RUN:      $(systemctl show trust-nobody-autodeploy.timer -p NextElapseUSecRealtime --value 2>/dev/null || true)"
fi
for key in LAST_CHECK LAST_ATTEMPT_TAG LAST_OK_TAG LAST_OK_SHA LAST_FAILED_TAG LAST_FAILED_SHA BLOCKED_TAG BLOCKED_SHA LAST_DEFERRED_TAG LAST_DEFERRED_AT TAG_INTEGRITY_FAILED; do
  val="$(state_get "$key" || true)"
  [ -n "$val" ] && echo "  ${key}=${val}"
done
[ -f "$STATE_FILE" ] || echo "  (no state file yet: ${STATE_FILE})"
if [ -f "$EMERGENCY_LOG" ]; then
  echo "  emergency override log: ${EMERGENCY_LOG} (last entry: $(tail -n 1 "$EMERGENCY_LOG" 2>/dev/null | cut -f1,4,5))"
fi

echo
echo "--- Service and resources ---"
if [ "$TEST_MODE" != "1" ] && command -v systemctl >/dev/null 2>&1; then
  service_state="$(systemctl is-active "$SERVICE" 2>/dev/null || true)"
  [ -n "$service_state" ] || service_state="unknown"
  echo "  ${SERVICE}.service: ${service_state}"
  systemctl show "$SERVICE" -p MainPID,MemoryCurrent,MemoryPeak,MemoryHigh,MemoryMax,MemorySwapCurrent,CPUUsageNSec --no-pager 2>/dev/null | sed 's/^/  /' || true
else
  echo "  systemctl not available in this environment"
fi
echo "  local health (http://127.0.0.1:${GAME_PORT}/api/health):"
if "$CURL_CMD" -fsS --max-time 5 "http://127.0.0.1:${GAME_PORT}/api/health"; then echo; local_health="OK"; else echo "unreachable"; fi

echo
echo "--- Public HTTPS health ---"
if [ -n "$DOMAIN" ]; then
  echo "  https://${DOMAIN}/api/health"
  if "$CURL_CMD" -fsS --max-time 8 "https://${DOMAIN}/api/health"; then echo; public_health="OK"; else echo "FAILED"; public_health="FAIL"; fi
else
  echo "  domain not detected from ${CADDYFILE}; skipped"
fi

echo
if [ -f "$ENV_FILE" ] && [ -r "$ENV_FILE" ]; then
  token="$(env_get DEPLOY_TOKEN "$ENV_FILE")"
  if [ -n "$token" ]; then
    drain_json="$(internal_request GET /api/internal/status "$token" 2>/dev/null || true)"
    if [ -n "$drain_json" ]; then echo "Internal drain status: ${drain_json}"; fi
  fi
else
  echo "Internal drain status: not read (run with sudo to read ${ENV_FILE})"
fi

echo
echo "Summary: active=${cur:-none} service=${service_state} local_health=${local_health} public_health=${public_health}"
if [ "$local_health" = "OK" ] && { [ "$service_state" = "active" ] || [ "$TEST_MODE" = "1" ]; }; then
  exit 0
fi
exit 1
