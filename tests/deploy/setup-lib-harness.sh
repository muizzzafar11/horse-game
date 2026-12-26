#!/usr/bin/env bash
# Local tests for setup-time helpers: safe Caddy /api/internal merge, trusted
# bundle static checks, fixed production paths and config defaults. No systemd,
# SELinux or caddy binary is required (caddy validate runs on the target host).
set -Eeuo pipefail

# Do not read the developer's global/system Git config. Use a fixed fictional identity.
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME="Trust Nobody Test"
export GIT_AUTHOR_EMAIL="trust-nobody-test@example.invalid"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/tn-setup-lib-test.XXXXXX")"
cleanup() {
  local rc=$?
  rm -rf "$WORK"
  if [ "$rc" -ne 0 ]; then
    echo "Setup library harness exited with code ${rc}: ${PASS:-0} passed, ${FAIL:-0} failed." >&2
  fi
  exit "$rc"
}
trap cleanup EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "ok - setup-lib: $*"; }
fail() { FAIL=$((FAIL + 1)); echo "NOT OK - setup-lib: $*" >&2; }
check_eq() {
  if [ "$1" = "$2" ]; then pass "$3"; else echo "  expected: [$2]" >&2; echo "  actual:   [$1]" >&2; fail "$3"; fi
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
check_file() { if [ -e "$1" ]; then pass "$2"; else echo "  missing: $1" >&2; fail "$2"; fi; }

export TN_TEST_MODE=1
export TN_APP_ROOT="${WORK}/app"
export TN_STATE_DIR="${WORK}/state"
export TN_ENV_FILE="${WORK}/env"
export TN_AUTO_DEPLOY_CONF="${WORK}/conf"
export TN_SYSTEMD_DIR="${WORK}/systemd"
export TN_LOCK_FILE="${WORK}/lock"
export TN_CADDYFILE="${WORK}/Caddyfile"
# shellcheck source=deploy/oracle/common-ol9.sh
source "${ROOT}/deploy/oracle/common-ol9.sh"

# ---------- Caddy merge ----------
CAT1="${WORK}/Caddyfile.simple"
cat > "$CAT1" <<'EOF'
trust-nobody-api.duckdns.org {
	encode zstd gzip
	reverse_proxy 127.0.0.1:8787
}
EOF
if caddy_has_internal_protection "$CAT1"; then fail "simple Caddyfile should not be detected as protected"; else pass "simple Caddyfile is detected as unprotected"; fi
OUT1="${WORK}/Caddyfile.simple.out"
merge_caddy_internal_protection "$CAT1" "$OUT1" "trust-nobody-api.duckdns.org"
check_eq "$?" "0" "merge succeeds for a simple existing Caddyfile"
check_contains "$(cat "$OUT1")" "@internal path /api/internal /api/internal/*" "merge adds exact and wildcard internal matcher"
check_contains "$(cat "$OUT1")" "respond @internal 404" "merge adds 404 responder"
check_contains "$(cat "$OUT1")" "reverse_proxy 127.0.0.1:8787" "merge keeps the existing reverse_proxy directive"
check_contains "$(cat "$OUT1")" "encode zstd gzip" "merge keeps other existing directives"
LINE_MATCH="$(grep -n '@internal path' "$OUT1" | cut -d: -f1)"
LINE_PROXY="$(grep -n 'reverse_proxy 127.0.0.1:8787' "$OUT1" | cut -d: -f1)"
if [ "$LINE_MATCH" -lt "$LINE_PROXY" ]; then pass "merge inserts protection before reverse_proxy"; else fail "merge inserts protection before reverse_proxy"; fi
if caddy_has_internal_protection "$OUT1"; then pass "merged Caddyfile is detected as protected"; else fail "merged Caddyfile is detected as protected"; fi
check_eq "$(grep -c '@internal' "$CAT1")" "0" "merge does not modify the source file"
# Running merge again on already-protected config is refused by the presence check.
if caddy_has_internal_protection "$CAT1"; then fail "source remains unprotected"; else pass "source remains unprotected"; fi

# Multi-site config with nested blocks: only the target site gets the rule.
CAT2="${WORK}/Caddyfile.multi"
cat > "$CAT2" <<'EOF'
{
	email admin@example.com
}

trust-nobody-api.duckdns.org, www.trust-nobody-api.duckdns.org {
	header {
		-Server
	}
	@assets path /assets/*
	file_server @assets
	reverse_proxy 127.0.0.1:8787 {
		flush_interval -1
	}
}

other.example.com {
	reverse_proxy 127.0.0.1:9000
}
EOF
OUT2="${WORK}/Caddyfile.multi.out"
merge_caddy_internal_protection "$CAT2" "$OUT2" "trust-nobody-api.duckdns.org"
check_eq "$?" "0" "merge succeeds for a multi-site Caddyfile with global options"
check_eq "$(grep -c '@internal path /api/internal /api/internal/\*' "$OUT2")" "1" "merge adds exactly one protection block in a multi-site file"
check_contains "$(cat "$OUT2")" "reverse_proxy 127.0.0.1:9000" "merge leaves the other site unchanged"
check_contains "$(cat "$OUT2")" "file_server @assets" "merge keeps nested matcher blocks"
# Ensure insertion is inside the target site, not the other site.
awk 'BEGIN{site=""; found=0} /^[^ \t#].*\{/{site=$0} /@internal path/{if (site ~ /trust-nobody-api\.duckdns\.org/) found=1} END{exit !found}' "$OUT2"
check_eq "$?" "0" "protection is inserted inside the domain site block"

# Localhost proxy spelling is also merged.
CAT3="${WORK}/Caddyfile.localhost"
cat > "$CAT3" <<'EOF'
trust-nobody-api.duckdns.org {
	reverse_proxy localhost:8787
}
EOF
OUT3="${WORK}/Caddyfile.localhost.out"
merge_caddy_internal_protection "$CAT3" "$OUT3" "trust-nobody-api.duckdns.org"
check_eq "$?" "0" "merge accepts localhost:8787 reverse_proxy"
check_contains "$(cat "$OUT3")" "@internal path /api/internal /api/internal/*" "localhost merge adds internal protection"

# Already protected custom formats.
CAT4="${WORK}/Caddyfile.already"
cat > "$CAT4" <<'EOF'
trust-nobody-api.duckdns.org {
	handle /api/internal/* {
		respond 404
	}
	reverse_proxy 127.0.0.1:8787
}
EOF
if caddy_has_internal_protection "$CAT4"; then pass "custom handle /api/internal protection is detected"; else fail "custom handle /api/internal protection is detected"; fi
CAT5="${WORK}/Caddyfile.already2"
cat > "$CAT5" <<'EOF'
trust-nobody-api.duckdns.org {
	@internal path /api/internal*
	respond @internal 404
	reverse_proxy 127.0.0.1:8787
}
EOF
if caddy_has_internal_protection "$CAT5"; then pass "custom @internal path wildcard protection is detected"; else fail "custom @internal path wildcard protection is detected"; fi

# Refusals (unsafe merge must fail closed, not overwrite).
CAT6="${WORK}/Caddyfile.noproxy"
cat > "$CAT6" <<'EOF'
other.example.com {
	reverse_proxy 127.0.0.1:9000
}
EOF
if merge_caddy_internal_protection "$CAT6" "${WORK}/out6" "trust-nobody-api.duckdns.org"; then fail "merge refuses a file without the target site"; else pass "merge refuses a file without the target site"; fi
CAT7="${WORK}/Caddyfile.wrongport"
cat > "$CAT7" <<'EOF'
trust-nobody-api.duckdns.org {
	reverse_proxy 127.0.0.1:9000
}
EOF
if merge_caddy_internal_protection "$CAT7" "${WORK}/out7" "trust-nobody-api.duckdns.org"; then fail "merge refuses a target site without the 8787 proxy"; else pass "merge refuses a target site without the 8787 proxy"; fi
CAT8="${WORK}/Caddyfile.oneline"
cat > "$CAT8" <<'EOF'
trust-nobody-api.duckdns.org { reverse_proxy 127.0.0.1:8787 }
EOF
if merge_caddy_internal_protection "$CAT8" "${WORK}/out8" "trust-nobody-api.duckdns.org"; then fail "merge refuses an inline site block instead of guessing"; else pass "merge refuses an inline site block instead of guessing"; fi

# ---------- Template and unit static checks ----------
TEMPLATE="$(cat "${ROOT}/deploy/oracle/Caddyfile")"
check_contains "$TEMPLATE" "@internal path /api/internal /api/internal/*" "Caddyfile template blocks /api/internal and /api/internal/*"
check_contains "$TEMPLATE" "respond @internal 404" "Caddyfile template returns 404 for internal paths"
check_contains "$(cat "${ROOT}/deploy/oracle/trust-nobody-autodeploy.service")" "ExecStart=/bin/bash /usr/local/lib/trust-nobody-deploy/auto-deploy-ol9.sh" "auto-deploy unit executes the root-owned trusted script"
check_not_contains "$(cat "${ROOT}/deploy/oracle/trust-nobody-autodeploy.service")" "/opt/trust-nobody/repository" "auto-deploy unit does not execute or depend on the opc-owned repository path"

SETUP="$(cat "${ROOT}/deploy/oracle/setup-ol9.sh")"
check_contains "$SETUP" "install_trusted_deploy_bundle" "setup installs the trusted deploy bundle"
check_contains "$SETUP" "migrate_legacy_layout" "setup uses the resumable migration library"
check_contains "$SETUP" "merge_caddy_internal_protection" "setup merges Caddy internal protection"
check_contains "$SETUP" "DEPLOY_MIN_AVAILABLE_MB" "setup writes resource preflight defaults"
check_contains "$SETUP" "MemoryMax=448M" "setup app memory hard limit matches reviewed values"
check_not_contains "$SETUP" "rm -rf \"$SHARED_DIR/legacy-data\"" "setup no longer deletes existing legacy data backups"

COMMON="$(cat "${ROOT}/deploy/oracle/common-ol9.sh")"
check_not_contains "$COMMON" "dnf install" "shared deploy library never installs packages from auto-deploy"
check_contains "$COMMON" "verify_release_tags" "shared library verifies release tag integrity"
check_contains "$COMMON" "preflight_deploy_resources" "shared library has pre-deployment resource checks"
check_contains "$COMMON" "guard_trusted_execution" "shared library refuses untrusted root script copies"

# ---------- Production paths ignore TN_* overrides ----------
# shellcheck disable=SC2016
PROD_PATHS="$(env -u TN_TEST_MODE TN_APP_ROOT=/tmp/evil TN_LOCK_FILE=/tmp/evil.lock TN_CURL=/tmp/evil-curl \
  bash -c 'source "$1"; printf "%s|%s|%s|%s" "$APP_ROOT" "$LOCK_FILE" "$CURL_CMD" "$TEST_MODE"' _ \
  "${ROOT}/deploy/oracle/common-ol9.sh")"
check_eq "$PROD_PATHS" "/opt/trust-nobody|/run/trust-nobody/deploy.lock|curl|0" "production paths and commands ignore TN_* overrides"

# Caddy merge function exists in production mode too (source with no test env).
# shellcheck disable=SC2016
env -u TN_TEST_MODE bash -c 'source "$1"; declare -F merge_caddy_internal_protection >/dev/null && declare -F preflight_deploy_resources >/dev/null' _ \
  "${ROOT}/deploy/oracle/common-ol9.sh"
check_eq "$?" "0" "production library defines merge and preflight functions"

# ---------- Unit and config file presence ----------
for f in common-ol9.sh migrate-lib.sh setup-ol9.sh release-ol9.sh update-ol9.sh rollback-ol9.sh status-ol9.sh auto-deploy-ol9.sh; do
  check_file "${ROOT}/deploy/oracle/${f}" "deploy script exists: ${f}"
done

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

echo
echo "Setup library harness results: ${PASS} passed, ${FAIL} failed."
if [ "$FAIL" -ne 0 ]; then exit 1; fi
