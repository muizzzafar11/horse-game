#!/usr/bin/env bash
# Local test harness for the Oracle Linux 9 release scripts.
# It uses a real local git repository and small stubs for npm, curl and
# systemctl. It tests release switching, automatic rollback on failed health
# checks, build failure handling, retention, rollback commands, deployment
# locking, auto-deploy tag selection, failed-release blocking, rollback
# protection and explicit retry. It does not test systemd, SELinux, Caddy,
# firewalld or a real Oracle Linux host.
set -Eeuo pipefail

# Do not read the developer's global/system Git config. Use a fixed fictional identity.
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME="Trust Nobody Test"
export GIT_AUTHOR_EMAIL="trust-nobody-test@example.invalid"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ -x /tmp/tn-node22/bin/node ]; then
  PATH="/tmp/tn-node22/bin:${PATH}"
  export PATH
fi
NODE_BIN="$(command -v node)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/tn-deploy-test.XXXXXX")"
BG_PID=""
cleanup() {
  local rc=$?
  if [ -n "$BG_PID" ]; then
    kill "$BG_PID" 2>/dev/null || true
    wait "$BG_PID" 2>/dev/null || true
  fi
  if [ "${TN_TEST_KEEP:-0}" = "1" ]; then
    echo "Test workspace kept at ${WORK}"
  else
    rm -rf "$WORK"
  fi
  if [ "$rc" -ne 0 ]; then
    echo "Deployment harness exited with code ${rc}: ${PASS:-0} passed, ${FAIL:-0} failed." >&2
  fi
  exit "$rc"
}
trap cleanup EXIT

PASS=0
FAIL=0
OUT="${WORK}/out.log"
pass() { PASS=$((PASS + 1)); echo "ok - $*"; }
fail_plain() {
  FAIL=$((FAIL + 1))
  echo "NOT OK - $*" >&2
}
fail() {
  fail_plain "$@"
  if [ -f "$OUT" ]; then tail -n 25 "$OUT" | sed 's/^/    | /' >&2; fi
}
check_eq() {
  if [ "$1" = "$2" ]; then pass "$3"; else echo "  expected: [$2]" >&2; echo "  actual:   [$1]" >&2; fail "$3"; fi
}
check_ne() {
  if [ "$1" != "$2" ]; then pass "$3"; else echo "  both values: [$1]" >&2; fail "$3"; fi
}
# Literal substring checks use Bash pattern matching. Do not pipe through
# grep -q: under pipefail, grep exits on the first match while printf is still
# writing, so printf can die with SIGPIPE (exit 141) and turn a real match into
# a false failure on large inputs.
text_contains() { [[ "$1" == *"$2"* ]]; }
check_contains() {
  if text_contains "$1" "$2"; then pass "$3"; else echo "  missing text: [$2]" >&2; fail "$3"; fi
}
check_not_contains() {
  if text_contains "$1" "$2"; then echo "  unexpected text: [$2]" >&2; fail "$3"; else pass "$3"; fi
}
check_file() {
  if [ -e "$1" ]; then pass "$2"; else echo "  missing file: $1" >&2; fail "$2"; fi
}
check_no_file() {
  if [ -e "$1" ]; then echo "  unexpected file: $1" >&2; fail "$2"; else pass "$2"; fi
}
run() {
  set +e
  "$@" >"$OUT" 2>&1
  RC=$?
  set -e
}

STUBS="${WORK}/stubs"
mkdir -p "$STUBS"
cat > "${STUBS}/npm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'npm %s\n' "$*" >> "${TN_TEST_NPM_LOG:?}"
version="$("${TN_NODE:-node}" -e "console.log(require('./package.json').version)")"
if [ "$version" = "9.9.9" ]; then
  echo "simulated npm ci failure for version 9.9.9" >&2
  exit 1
fi
mkdir -p node_modules/tsx node_modules/.bin
printf '{"name":"tsx","version":"stub"}\n' > node_modules/tsx/package.json
printf '{}\n' > node_modules/.package-lock.json
EOF
cat > "${STUBS}/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
args=("$@")
url="${args[${#args[@]}-1]}"
case "$url" in
  *"/api/internal/drain"|*"/api/internal/status")
    cfg=""
    i=0
    while [ "$i" -lt "${#args[@]}" ]; do
      if [ "${args[$i]}" = "--config" ]; then
        i=$((i + 1))
        cfg="${args[$i]:-}"
      fi
      i=$((i + 1))
    done
    if [ -z "$cfg" ] || [ ! -f "$cfg" ]; then echo "missing curl config" >&2; exit 22; fi
    if ! grep -Fq "x-deploy-token: ${TN_TEST_TOKEN:-}" "$cfg"; then echo "bad deploy token" >&2; exit 22; fi
    if [ "${TN_TEST_DRAIN_FAIL:-0}" = "1" ]; then echo "simulated drain failure" >&2; exit 22; fi
    if [ "${url##*/}" = "status" ]; then
      printf '{"draining":true,"activeMatches":%s}\n' "${TN_TEST_ACTIVE_MATCHES:-0}"
    else
      printf '{"ok":true}\n'
    fi
    exit 0
    ;;
  *"/api/health")
    if [ "${TN_TEST_HEALTH_FAIL_ALL:-0}" = "1" ] || [ -f "${TN_APP_ROOT}/current/UNHEALTHY" ]; then
      echo "unhealthy release" >&2
      exit 22
    fi
    rel=""
    if [ -L "${TN_APP_ROOT}/current" ]; then rel="$(basename "$(readlink "${TN_APP_ROOT}/current")")"; fi
    if [ -n "$rel" ]; then
      printf '{"ok":true,"ready":true,"release":"%s"}\n' "$rel"
    else
      printf '{"ok":true}\n'
    fi
    exit 0
    ;;
  *)
    printf '{"ok":true}\n'
    exit 0
    ;;
esac
EOF
cat > "${STUBS}/systemctl" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "${STUBS}/npm" "${STUBS}/curl" "${STUBS}/systemctl"

export TN_TEST_MODE=1
export TN_APP_ROOT="${WORK}/app"
export TN_REPO_DIR_UNUSED=""
export TN_DEPLOY_USER=opc
export TN_BRANCH=trust-nobody
export TN_DOMAIN=""
export TN_NODE="$NODE_BIN"
export TN_NPM="${STUBS}/npm"
export TN_CURL="${STUBS}/curl"
export TN_SYSTEMCTL="${STUBS}/systemctl"
export TN_CA_FILE="${WORK}/ca.crt"
export TN_CADDYFILE="${WORK}/Caddyfile"
export TN_ENV_FILE="${WORK}/trust-nobody.env"
export TN_AUTO_DEPLOY_CONF="${WORK}/trust-nobody-autodeploy.conf"
export TN_SYSTEMD_DIR="${WORK}/systemd"
export TN_STATE_DIR="${WORK}/state"
export TN_STATE_FILE="${WORK}/state/auto-deploy.state"
export TN_HISTORY_FILE="${WORK}/app/shared/deploy-history.log"
export TN_LOCK_FILE="${WORK}/trust-nobody-deploy.lock"
export TN_NPM_CACHE_DIR="${WORK}/npm-cache"
export TN_TEST_NPM_LOG="${WORK}/npm.log"
export TN_TEST_TOKEN="test-token-0123456789abcdef0123456789abcdef"
export TN_HEALTH_RETRIES=1
export TN_HEALTH_SLEEP=0
export TN_HTTPS_RETRIES=1
export TN_HTTPS_SLEEP=0
export TN_DRAIN_POLL_SECONDS=0
export TN_KEEP_RELEASES=3
export TN_MIN_FREE_MB=1
export TN_VALIDATE_RELEASE=0
export TN_SKIP_PUBLIC_CHECK=1

mkdir -p "$TN_APP_ROOT/releases" "$TN_APP_ROOT/shared" "$TN_STATE_DIR" "$TN_SYSTEMD_DIR"
printf 'DEPLOY_TOKEN=%s\n' "$TN_TEST_TOKEN" > "$TN_ENV_FILE"
chmod 600 "$TN_ENV_FILE"
cat > "$TN_AUTO_DEPLOY_CONF" <<'EOF'
AUTO_DEPLOY_ENABLED=true
AUTO_DEPLOY_INTERVAL=5min
DRAIN_TIMEOUT_SECONDS=180
EOF
printf '[Unit]\nDescription=test\n' > "${TN_SYSTEMD_DIR}/trust-nobody.service"
: > "$TN_TEST_NPM_LOG"

ORIGIN="${WORK}/origin.git"
SEED="${WORK}/seed"
REPO="${TN_APP_ROOT}/repository"
git init --bare -b trust-nobody "$ORIGIN" >/dev/null 2>&1
mkdir -p "${SEED}/src/server"
git init -b trust-nobody "$SEED" >/dev/null 2>&1
git -C "$SEED" config user.email "trust-nobody-test@example.invalid"
git -C "$SEED" config user.name "Trust Nobody Test"
printf '{"name":"trust-nobody-fixture","version":"1.0.0","private":true,"dependencies":{"tsx":"^4.19.2"}}\n' > "${SEED}/package.json"
printf '{}\n' > "${SEED}/package-lock.json"
printf 'export const fixture = true;\n' > "${SEED}/src/server/index.ts"
git -C "$SEED" add -A
git -C "$SEED" commit -m "Release A" >/dev/null
git -C "$SEED" remote add origin "$ORIGIN"
TAG_A="release-20260101-000001"
git -C "$SEED" tag -a -m "Release A" "$TAG_A"
git -C "$SEED" push -u origin trust-nobody >/dev/null 2>&1
git -C "$SEED" push origin "refs/tags/${TAG_A}" >/dev/null 2>&1
SHA_A="$(git -C "$SEED" rev-parse HEAD)"
git clone "$ORIGIN" "$REPO" >/dev/null 2>&1
git -C "$REPO" config user.email "trust-nobody-test@example.invalid"
git -C "$REPO" config user.name "Trust Nobody Test"

new_commit() {
  local msg="$1" tag="${2:-}" version="${3:-1.0.0}" unhealthy="${4:-0}"
  printf '{"name":"trust-nobody-fixture","version":"%s","private":true,"dependencies":{"tsx":"^4.19.2"}}\n' "$version" > "${SEED}/package.json"
  printf '// %s\n' "$msg" >> "${SEED}/src/server/index.ts"
  if [ "$unhealthy" = "1" ]; then : > "${SEED}/UNHEALTHY"; else rm -f "${SEED}/UNHEALTHY"; fi
  git -C "$SEED" add -A
  git -C "$SEED" commit -m "$msg" >/dev/null
  if [ -n "$tag" ]; then git -C "$SEED" tag -a -m "$msg" "$tag"; fi
  git -C "$SEED" push origin trust-nobody >/dev/null 2>&1
  if [ -n "$tag" ]; then git -C "$SEED" push origin "refs/tags/${tag}" >/dev/null 2>&1; fi
}

active_sha() { basename "$(readlink "${TN_APP_ROOT}/current" 2>/dev/null || echo none)"; }
previous_sha() {
  if [ -L "${TN_APP_ROOT}/previous" ]; then basename "$(readlink "${TN_APP_ROOT}/previous")"; else echo none; fi
}
npm_calls() { wc -l < "$TN_TEST_NPM_LOG" | tr -d ' '; }
state_val() {
  [ -f "$TN_STATE_FILE" ] || { echo ""; return 0; }
  grep -E "^${1}=" "$TN_STATE_FILE" | tail -n 1 | cut -d= -f2- || true
}
history_last_status() { tail -n 1 "$TN_HISTORY_FILE" | cut -f2; }
release_script="${ROOT}/deploy/oracle/release-ol9.sh"
rollback_script="${ROOT}/deploy/oracle/rollback-ol9.sh"
auto_script="${ROOT}/deploy/oracle/auto-deploy-ol9.sh"
status_script="${ROOT}/deploy/oracle/status-ol9.sh"

# 1. Initial deploy A.
run bash "$release_script" --ref origin/trust-nobody
check_eq "$RC" "0" "manual deploy of release A succeeds"
check_contains "$(cat "$OUT")" "All active matches finished; drain complete." "deploy uses the token-protected drain endpoint"
check_eq "$(active_sha)" "$SHA_A" "current symlink points to release A"
check_eq "$(previous_sha)" "none" "previous symlink is empty after first release"
check_eq "$(npm_calls)" "1" "release A installed dependencies once as the deployment user"
check_not_contains "$(cat "$OUT")" "$TN_TEST_TOKEN" "deploy output does not leak DEPLOY_TOKEN"

# Auto-deploy with no newer approved tag does nothing.
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy with only the active tag is a no-op"
check_eq "$(active_sha)" "$SHA_A" "auto-deploy keeps release A when no newer tag exists"
check_eq "$(npm_calls)" "1" "auto-deploy does not reinstall dependencies when no release is eligible"

# 2. Deploy B.
new_commit "Release B" "release-20260101-000002" "1.1.0" "0"
SHA_B="$(git -C "$SEED" rev-parse HEAD)"
TAG_B="release-20260101-000002"
run bash "$release_script" --ref origin/trust-nobody
check_eq "$RC" "0" "manual deploy of release B succeeds"
check_eq "$(active_sha)" "$SHA_B" "current symlink points to release B"
check_eq "$(previous_sha)" "$SHA_A" "previous symlink points to release A"
check_eq "$(history_last_status)" "success" "history records a successful deployment"
check_eq "$(npm_calls)" "2" "release B installed dependencies once"

# 3. Roll back to previous (A) and confirm no dependency installation.
run bash "$rollback_script" --to-previous
check_eq "$RC" "0" "rollback --to-previous succeeds"
check_eq "$(active_sha)" "$SHA_A" "rollback switches current back to release A"
check_eq "$(previous_sha)" "$SHA_B" "rollback records release B as previous"
check_eq "$(npm_calls)" "2" "rollback does not reinstall dependencies"
check_eq "$(state_val BLOCKED_SHA)" "$SHA_B" "rollback blocks the rolled-back release commit in auto-deploy state"
check_eq "$(state_val BLOCKED_TAG)" "$TAG_B" "rollback blocks the rolled-back release tag in auto-deploy state"

# 4. Roll back to a specified commit (B).
run bash "$rollback_script" --to-commit "$SHA_B"
check_eq "$RC" "0" "rollback --to-commit SHA succeeds"
check_eq "$(active_sha)" "$SHA_B" "rollback --to-commit selects release B"
check_eq "$(previous_sha)" "$SHA_A" "rollback --to-commit sets previous to release A"
check_eq "$(npm_calls)" "2" "rollback --to-commit reuses prepared dependencies"
run bash "$rollback_script" --list
check_eq "$RC" "0" "rollback --list succeeds"
check_contains "$(cat "$OUT")" "$SHA_B" "rollback --list shows the active release"
check_contains "$(cat "$OUT")" "rollback" "rollback --list shows deployment history"

# 5. Deploy C and D; retention keeps the last three successful releases.
new_commit "Release C" "release-20260101-000003" "1.2.0" "0"
SHA_C="$(git -C "$SEED" rev-parse HEAD)"
run bash "$release_script" --ref origin/trust-nobody
check_eq "$RC" "0" "manual deploy of release C succeeds"
check_eq "$(previous_sha)" "$SHA_B" "previous symlink points to release B after deploying C"

new_commit "Release D" "release-20260101-000004" "1.3.0" "0"
SHA_D="$(git -C "$SEED" rev-parse HEAD)"
TAG_D="release-20260101-000004"
run bash "$release_script" --ref origin/trust-nobody
check_eq "$RC" "0" "manual deploy of release D succeeds"
check_eq "$(active_sha)" "$SHA_D" "current symlink points to release D"
check_eq "$(previous_sha)" "$SHA_C" "previous symlink points to release C"
check_eq "$(npm_calls)" "4" "releases C and D each installed dependencies once"
check_file "${TN_APP_ROOT}/releases/${SHA_D}" "newest release D directory is retained"
check_file "${TN_APP_ROOT}/releases/${SHA_C}" "previous release C directory is retained"
check_file "${TN_APP_ROOT}/releases/${SHA_B}" "third newest successful release B directory is retained"
check_no_file "${TN_APP_ROOT}/releases/${SHA_A}" "oldest release A was pruned after four successful deployments"

# 6. Manual rollback is not undone by auto-deploy.
run bash "$rollback_script" --to-previous
check_eq "$RC" "0" "manual rollback from D to C succeeds"
check_eq "$(active_sha)" "$SHA_C" "active release is C after rollback"
check_eq "$(state_val BLOCKED_TAG)" "$TAG_D" "rollback blocks tag D"
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy timer run after manual rollback exits cleanly"
check_eq "$(active_sha)" "$SHA_C" "auto-deploy does not undo manual rollback"
check_eq "$(npm_calls)" "4" "auto-deploy does not build anything while rollback protection is active"
check_contains "$(cat "$OUT")" "No newer approved release found" "auto-deploy reports no eligible release after rollback"

# 7. A newer approved release supersedes the rollback floor.
new_commit "Release E" "release-20260101-000005" "1.4.0" "0"
SHA_E="$(git -C "$SEED" rev-parse HEAD)"
TAG_E="release-20260101-000005"
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy deploys newer approved release E"
check_eq "$(active_sha)" "$SHA_E" "active release is E after auto-deploy"
check_eq "$(previous_sha)" "$SHA_C" "previous release is C after auto-deploy E"
check_eq "$(npm_calls)" "5" "auto-deploy E installed dependencies once"
check_eq "$(state_val BLOCKED_TAG)" "" "successful auto-deploy clears rollback blocking markers"
check_eq "$(state_val LAST_OK_TAG)" "$TAG_E" "auto-deploy state records the last successful tag"

# 8. A failed health check auto-restores the previous release without npm ci.
new_commit "Release F unhealthy" "release-20260101-000006" "1.5.0" "1"
SHA_F="$(git -C "$SEED" rev-parse HEAD)"
TAG_F="release-20260101-000006"
run bash "$auto_script"
check_ne "$RC" "0" "auto-deploy exits non-zero when new release F is unhealthy"
check_eq "$(active_sha)" "$SHA_E" "failed health check restores previous release E"
check_eq "$(previous_sha)" "$SHA_C" "previous symlink is restored to C after failed deployment"
check_no_file "${TN_APP_ROOT}/releases/${SHA_F}" "failed release F directory is removed"
check_eq "$(state_val LAST_FAILED_TAG)" "$TAG_F" "failed tag F is recorded in auto-deploy state"
check_eq "$(state_val LAST_FAILED_SHA)" "$SHA_F" "failed commit F is recorded in auto-deploy state"
check_eq "$(npm_calls)" "6" "release F was built once before its health check failed"
check_contains "$(cat "$OUT")" "Restoring previous release" "failed deployment logs the automatic rollback"
check_contains "$(cat "$OUT")" "healthy again" "automatic rollback confirms the restored release is healthy"

# 9. The same failed release is not retried automatically.
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy after failed F is a no-op"
check_eq "$(active_sha)" "$SHA_E" "active release stays E; failed F is not retried"
check_eq "$(npm_calls)" "6" "no new npm ci for the blocked failed release"
check_eq "$(state_val LAST_FAILED_TAG)" "$TAG_F" "failed tag marker remains until superseded or retried"
check_contains "$(cat "$OUT")" "No newer approved release found" "auto-deploy reports the failed release as ineligible"

# 10. A newer approved release supersedes the failed tag.
new_commit "Release G" "release-20260101-000007" "1.6.0" "0"
SHA_G="$(git -C "$SEED" rev-parse HEAD)"
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy deploys newer healthy release G"
check_eq "$(active_sha)" "$SHA_G" "active release is G after superseding failed F"
check_eq "$(previous_sha)" "$SHA_E" "previous release is E after deploying G"
check_eq "$(npm_calls)" "7" "release G installed dependencies once"
check_eq "$(state_val LAST_FAILED_TAG)" "" "successful deploy G clears failed tag markers"

# 11. Manual rollback from G to E is protected; explicit retry redeploys G.
run bash "$rollback_script" --to-previous
check_eq "$RC" "0" "manual rollback from G to E succeeds"
check_eq "$(active_sha)" "$SHA_E" "active release is E after rollback from G"
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy after rollback from G exits cleanly"
check_eq "$(active_sha)" "$SHA_E" "auto-deploy does not redeploy rolled-back G"
check_eq "$(npm_calls)" "7" "no dependency installation while rollback protection is active"
run bash "$auto_script" --retry
check_eq "$RC" "0" "auto-deploy --retry succeeds"
check_eq "$(active_sha)" "$SHA_G" "explicit retry redeploys the rolled-back approved release G"
check_eq "$(state_val BLOCKED_TAG)" "" "explicit retry clears rollback blocking markers"
check_eq "$(npm_calls)" "7" "retry reuses already prepared release G without npm ci"

# 12. A failed npm ci leaves the active release untouched and is blocked.
new_commit "Release I bad dependencies" "release-20260101-000008" "9.9.9" "0"
SHA_I="$(git -C "$SEED" rev-parse HEAD)"
TAG_I="release-20260101-000008"
run bash "$auto_script"
check_ne "$RC" "0" "auto-deploy exits non-zero when npm ci fails for release I"
check_eq "$(active_sha)" "$SHA_G" "failed dependency installation leaves active release G untouched"
check_eq "$(previous_sha)" "$SHA_E" "failed dependency installation does not change previous symlink"
check_no_file "${TN_APP_ROOT}/releases/${SHA_I}" "incomplete release I directory is removed"
check_eq "$(state_val LAST_FAILED_TAG)" "$TAG_I" "failed npm ci tag I is recorded"
check_eq "$(npm_calls)" "8" "release I attempted npm ci once and failed"
run bash "$auto_script"
check_eq "$RC" "0" "failed release I is not retried automatically"
check_eq "$(npm_calls)" "8" "no repeat npm ci attempt for failed release I"
check_eq "$(active_sha)" "$SHA_G" "active release remains G after blocked failure"

# 13. Auto-deploy disabled in config.
new_commit "Release H" "release-20260101-000009" "1.7.0" "0"
SHA_H="$(git -C "$SEED" rev-parse HEAD)"
TAG_H="release-20260101-000009"
sed -i.bak 's/^AUTO_DEPLOY_ENABLED=.*/AUTO_DEPLOY_ENABLED=false/' "$TN_AUTO_DEPLOY_CONF"
rm -f "${TN_AUTO_DEPLOY_CONF}.bak"
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy exits 0 when disabled"
check_contains "$(cat "$OUT")" "disabled" "auto-deploy reports that it is disabled"
check_eq "$(active_sha)" "$SHA_G" "disabled auto-deploy does not deploy release H"
check_eq "$(npm_calls)" "8" "disabled auto-deploy does not install dependencies"
sed -i.bak 's/^AUTO_DEPLOY_ENABLED=.*/AUTO_DEPLOY_ENABLED=true/' "$TN_AUTO_DEPLOY_CONF"
rm -f "${TN_AUTO_DEPLOY_CONF}.bak"

# 14. Concurrent deployments are prevented by the deployment lock.
git -C "$REPO" fetch --tags origin >/dev/null 2>&1
HOLDER="${ROOT}/deploy/oracle/common-ol9.sh"
bash -c 'source "$1"; TN_TEST_MODE=1; acquire_lock; sleep 4; release_lock' _ "$HOLDER" >"${WORK}/holder.log" 2>&1 &
BG_PID=$!
for _ in {1..50}; do
  [ -d "${TN_LOCK_FILE}.d" ] && break
  sleep 0.2
done
run bash "$release_script" --tag "$TAG_H" --no-fetch
check_ne "$RC" "0" "concurrent manual deployment is refused by the deployment lock"
check_contains "$(cat "$OUT")" "Another deployment operation is running" "lock refusal gives a clear message"
check_eq "$(active_sha)" "$SHA_G" "refused concurrent deployment leaves active release unchanged"
check_no_file "${TN_APP_ROOT}/releases/${SHA_H}" "refused concurrent deployment builds nothing"
wait "$BG_PID" 2>/dev/null || true
BG_PID=""
run bash "$release_script" --tag "$TAG_H" --no-fetch --retry
check_eq "$RC" "0" "deployment succeeds after the lock is released"
check_eq "$(active_sha)" "$SHA_H" "release H is active after unlocking"
check_eq "$(state_val LAST_FAILED_TAG)" "" "manual --retry clears failed auto-deploy markers"
check_contains "$(cat "$OUT")" "Deployment finished" "manual deployment reports success"

# 15. Rollback target health failure recovers the original release (exit 3).
: > "${TN_APP_ROOT}/releases/${SHA_E}/UNHEALTHY"
run bash "$rollback_script" --to-commit "$SHA_E"
check_eq "$RC" "3" "rollback to unhealthy release exits with code 3"
check_eq "$(active_sha)" "$SHA_H" "failed rollback restores the original active release H"
check_eq "$(previous_sha)" "$SHA_G" "failed rollback restores the previous symlink to G"
check_eq "$(history_last_status)" "rollback-failed" "failed rollback is recorded in history"
rm -f "${TN_APP_ROOT}/releases/${SHA_E}/UNHEALTHY"

# 16. A tag on another branch is not an approved release for this branch.
git -C "$SEED" checkout -b side-branch >/dev/null 2>&1
printf '{"name":"trust-nobody-fixture","version":"1.8.0","private":true,"dependencies":{"tsx":"^4.19.2"}}\n' > "${SEED}/package.json"
printf '// side branch\n' >> "${SEED}/src/server/index.ts"
git -C "$SEED" add -A
git -C "$SEED" commit -m "Side branch commit" >/dev/null
SIDE_TAG="release-20260101-009999"
git -C "$SEED" tag -a -m "Side branch release" "$SIDE_TAG"
git -C "$SEED" push origin "refs/tags/${SIDE_TAG}" >/dev/null 2>&1
git -C "$SEED" checkout trust-nobody >/dev/null 2>&1
run bash "$auto_script" --retry
check_eq "$RC" "0" "auto-deploy ignores a tag that is not on the configured branch"
check_eq "$(active_sha)" "$SHA_H" "active release H stays active when only an off-branch tag is newer"
check_eq "$(npm_calls)" "9" "no build for the off-branch tag"
check_contains "$(cat "$OUT")" "not on origin/trust-nobody" "auto-deploy logs why the off-branch tag was skipped"

# 17. Status script reports release, history, auto-deploy state and health.
run bash "$status_script"
check_eq "$RC" "0" "status-ol9.sh reports healthy local backend"
check_contains "$(cat "$OUT")" "Active release (current): ${SHA_H}" "status shows the active release"
check_contains "$(cat "$OUT")" "AUTO_DEPLOY_ENABLED=true" "status shows auto-deploy config"
check_contains "$(cat "$OUT")" "local_health=OK" "status summary shows local health OK"

# 18. Rollback target health failure where the original is also unhealthy (exit 4).
: > "${TN_APP_ROOT}/releases/${SHA_E}/UNHEALTHY"
: > "${TN_APP_ROOT}/releases/${SHA_H}/UNHEALTHY"
run bash "$rollback_script" --to-commit "$SHA_E"
check_eq "$RC" "4" "rollback exits with code 4 when both target and original are unhealthy"
check_eq "$(active_sha)" "$SHA_H" "current symlink still points to the original release after exit 4"
rm -f "${TN_APP_ROOT}/releases/${SHA_E}/UNHEALTHY" "${TN_APP_ROOT}/releases/${SHA_H}/UNHEALTHY"

# 19. Manual deployments follow the approved-tag policy; explicit emergency override.
new_commit "Untagged emergency release" "" "1.9.0" "0"
SHA_Z="$(git -C "$SEED" rev-parse HEAD)"
# A deployment-user-writable local annotated tag must not authorize a release.
git -C "$REPO" fetch origin trust-nobody >/dev/null 2>&1
git -C "$REPO" tag -a -m "forged local tag" release-20260101-009997 "$SHA_Z"
CALLS_BEFORE="$(npm_calls)"
run bash "$release_script" --ref origin/trust-nobody
check_ne "$RC" "0" "manual deploy of an untagged branch tip is refused"
check_contains "$(cat "$OUT")" "no approved release-YYYYMMDD-HHMMSS tag" "manual refusal explains the approved-tag policy"
check_eq "$(active_sha)" "$SHA_H" "refused manual deploy leaves the active release unchanged"
check_eq "$(npm_calls)" "$CALLS_BEFORE" "refused manual deploy builds nothing"
git -C "$REPO" tag -d "release-20260101-009997" >/dev/null 2>&1
run bash "$release_script" --ref origin/trust-nobody --emergency-override
check_ne "$RC" "0" "emergency override without a reason is refused"
check_eq "$(active_sha)" "$SHA_H" "emergency override refusal leaves the active release unchanged"
run bash "$release_script" --ref origin/trust-nobody --emergency-override --reason "Urgent security hotfix for test"
check_eq "$RC" "0" "emergency override with a reason deploys the untagged commit"
check_eq "$(active_sha)" "$SHA_Z" "emergency override activates the requested commit"
check_eq "$(tail -n 1 "$TN_HISTORY_FILE" | cut -f5)" "emergency-override" "history records emergency-override mode"
check_file "$TN_APP_ROOT/shared/emergency-overrides.log" "emergency override log file is written"
check_contains "$(cat "$TN_APP_ROOT/shared/emergency-overrides.log")" "Urgent security hotfix for test" "emergency override log records the reason"
check_contains "$(cat "$OUT")" "EMERGENCY OVERRIDE" "emergency override is logged to output"

# 20. Resource pressure defers an approved deployment without marking it failed.
new_commit "Release K" "release-20260101-000010" "2.0.0" "0"
SHA_K="$(git -C "$SEED" rev-parse HEAD)"
TAG_K="release-20260101-000010"
CALLS_BEFORE="$(npm_calls)"
run env TN_TEST_RESOURCE_CHECK=1 TN_TEST_AVAILABLE_MB=8 TN_TEST_SWAP_FREE_MB=512 TN_TEST_LOADAVG=0.1 TN_TEST_NCPU=2 \
  bash "$release_script" --tag "$TAG_K"
check_eq "$RC" "75" "manual deployment exits 75 when memory pressure defers it"
check_contains "$(cat "$OUT")" "deferred" "deferred deployment logs a clear message"
check_eq "$(active_sha)" "$SHA_Z" "deferred deployment leaves the active release unchanged"
check_eq "$(npm_calls)" "$CALLS_BEFORE" "deferred deployment does not run npm ci"
check_eq "$(state_val LAST_FAILED_TAG)" "" "deferred deployment does not mark the tag failed"
run env TN_TEST_RESOURCE_CHECK=1 TN_TEST_AVAILABLE_MB=512 TN_TEST_SWAP_FREE_MB=512 TN_TEST_LOADAVG=9.0 TN_TEST_NCPU=2 \
  bash "$release_script" --tag "$TAG_K" --no-fetch
check_eq "$RC" "75" "manual deployment exits 75 when CPU load pressure defers it"
check_eq "$(active_sha)" "$SHA_Z" "CPU-deferred deployment leaves the active release unchanged"
run bash "$release_script" --tag "$TAG_K" --no-fetch
check_eq "$RC" "0" "approved deployment succeeds when resource preflight passes"
check_eq "$(active_sha)" "$SHA_K" "approved release K is active"

# 21. A lightweight (non-annotated) tag is refused (fail closed).
new_commit "Lightweight tag commit" "" "2.1.0" "0"
TAG_LIGHT="release-20260101-000011"
git -C "$SEED" tag "$TAG_LIGHT"
git -C "$SEED" push origin "refs/tags/${TAG_LIGHT}" >/dev/null 2>&1
run bash "$auto_script"
check_ne "$RC" "0" "auto-deploy fails closed on a lightweight release tag"
check_contains "$(cat "$OUT")" "not an annotated tag" "lightweight tag failure explains why"
check_eq "$(active_sha)" "$SHA_K" "lightweight tag deploy leaves active release K unchanged"
check_eq "$(state_val TAG_INTEGRITY_FAILED)" "1" "lightweight tag sets the integrity failure marker"
git -C "$REPO" tag -d "$TAG_LIGHT" >/dev/null 2>&1
git -C "$SEED" tag -d "$TAG_LIGHT" >/dev/null 2>&1
git -C "$SEED" push origin ":refs/tags/${TAG_LIGHT}" >/dev/null 2>&1
run bash "$auto_script"
check_eq "$RC" "0" "auto-deploy recovers after the invalid tag is removed"
check_eq "$(state_val TAG_INTEGRITY_FAILED)" "" "successful tag verification clears the integrity failure marker"

# 22. A release tag that was replaced or redirected is refused (tag ledger).
new_commit "Tampered tag target" "" "2.2.0" "0"
SHA_TAMPER="$(git -C "$SEED" rev-parse HEAD)"
git -C "$REPO" tag -d "$TAG_K" >/dev/null 2>&1
git -C "$SEED" tag -f -a -m "Replaced tag" "$TAG_K" "$SHA_TAMPER" >/dev/null 2>&1
git -C "$SEED" push origin "+refs/tags/${TAG_K}" >/dev/null 2>&1
CALLS_BEFORE="$(npm_calls)"
run bash "$auto_script"
check_ne "$RC" "0" "auto-deploy fails closed when a release tag is replaced"
check_contains "$(cat "$OUT")" "replaced or redirected" "tag replacement failure explains why"
check_eq "$(active_sha)" "$SHA_K" "replaced tag does not change the active release"
check_eq "$(npm_calls)" "$CALLS_BEFORE" "replaced tag builds nothing"
check_eq "$(state_val TAG_INTEGRITY_FAILED)" "1" "replaced tag sets the integrity failure marker"

# 23. Repository copies of root scripts are refused when a trusted copy exists.
mkdir -p "${WORK}/trusted" "${WORK}/repo-deploy"
printf 'old trusted\n' > "${WORK}/trusted/release-ol9.sh"
printf 'different repo copy\n' > "${WORK}/repo-deploy/release-ol9.sh"
run bash -c 'source "$1"; TEST_MODE=0; TRUSTED_DEPLOY_DIR="$2"; guard_trusted_execution "$3/release-ol9.sh"' _ \
  "${ROOT}/deploy/oracle/common-ol9.sh" "${WORK}/trusted" "${WORK}/repo-deploy"
check_ne "$RC" "0" "root execution of a repository script that differs from the trusted copy is refused"
check_contains "$(cat "$OUT")" "Refusing to run" "trusted-execution refusal explains why"

# ---------- Regression: literal substring assertions on large multiline text ----------
# Build more than 128 KiB of multiline text so an early-exiting grep pipeline
# would trigger SIGPIPE under pipefail on any platform.
LARGE_HEAD=""
for i in {1..2000}; do
  LARGE_HEAD+="payload line ${i} xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"$'\n'
done
LARGE_MATCH_START="START_MARKER"$'\n'"${LARGE_HEAD}"
LARGE_MATCH_MIDDLE="${LARGE_HEAD}MIDDLE_MARKER"$'\n'"${LARGE_HEAD}"
LARGE_MATCH_END="${LARGE_HEAD}END_MARKER"
LARGE_NO_MATCH="${LARGE_HEAD}NO_MARKER_HERE"$'\n'"${LARGE_HEAD}"

# Run the real assertion helper in a subshell with pass and fail replaced by
# plain markers, so an expected negative result does not change the totals.
assertion_outcome() {
  local mode="$1" content="$2" needle="$3"
  (
    pass() { printf 'PASS'; }
    fail() { printf 'FAIL'; }
    if [ "$mode" = contains ]; then
      check_contains "$content" "$needle" "self-test"
    else
      check_not_contains "$content" "$needle" "self-test"
    fi
  ) 2>/dev/null
}

check_eq "$(assertion_outcome contains "$LARGE_MATCH_START" "START_MARKER")" "PASS" "literal assertion matches a large multiline value at the start"
check_eq "$(assertion_outcome contains "$LARGE_MATCH_MIDDLE" "MIDDLE_MARKER")" "PASS" "literal assertion matches a large multiline value in the middle"
check_eq "$(assertion_outcome contains "$LARGE_MATCH_END" "END_MARKER")" "PASS" "literal assertion matches a large multiline value at the end"
check_eq "$(assertion_outcome contains "$LARGE_NO_MATCH" "ABSENT_MARKER")" "FAIL" "literal assertion rejects an absent match in a large multiline value"
check_eq "$(assertion_outcome not_contains "$LARGE_NO_MATCH" "ABSENT_MARKER")" "PASS" "negative assertion accepts an absent match in a large multiline value"
check_eq "$(assertion_outcome not_contains "$LARGE_MATCH_START" "START_MARKER")" "FAIL" "negative assertion rejects a match at the start"
check_eq "$(assertion_outcome not_contains "$LARGE_MATCH_MIDDLE" "MIDDLE_MARKER")" "FAIL" "negative assertion rejects a match in the middle"
check_eq "$(assertion_outcome not_contains "$LARGE_MATCH_END" "END_MARKER")" "FAIL" "negative assertion rejects a match at the end"

# Redact test credentials before child harness output is copied to the CI log.
sanitize_log() {
  sed -E \
    -e "s/${TN_TEST_TOKEN}/<redacted>/g" \
    -e 's/(DEPLOY_TOKEN=)[^[:space:]]+/\1<redacted>/g' \
    -e 's/(x-deploy-token:)[^[:space:]]*/\1 <redacted>/g'
}

# Run a child harness and, on failure, print the exit code, every failed
# assertion name with its diagnostic lines, and the complete captured output.
run_child_harness() {
  local label="$1" harness="$2" log rc=0 summary=""
  log="${WORK}/${label}.log"
  set +e
  bash "$harness" >"$log" 2>&1
  rc=$?
  set -e
  if [ "$rc" -eq 0 ]; then
    pass "${label} passed"
    return 0
  fi
  fail_plain "${label} failed with exit code ${rc}"
  if summary="$(grep -E '^(NOT OK|  expected:|  actual:|  missing|  unexpected:|.*harness exited with code)' "$log")"; then
    echo "  ${label} failure summary:" >&2
    printf '%s\n' "$summary" | sanitize_log | sed 's/^/    /' >&2
  fi
  echo "  ---- begin ${label} full output (exit ${rc}) ----" >&2
  sanitize_log < "$log" | sed 's/^/    | /' >&2
  echo "  ---- end ${label} full output ----" >&2
}

MIGRATION_HARNESS="${ROOT}/tests/deploy/migration-harness.sh"
if [ -f "$MIGRATION_HARNESS" ]; then
  run_child_harness "migration harness" "$MIGRATION_HARNESS"
fi

SETUP_HARNESS="${ROOT}/tests/deploy/setup-lib-harness.sh"
if [ -f "$SETUP_HARNESS" ]; then
  run_child_harness "setup library harness" "$SETUP_HARNESS"
fi

echo
echo "Deployment harness results: ${PASS} passed, ${FAIL} failed."
if [ "$FAIL" -ne 0 ]; then exit 1; fi
