#!/usr/bin/env bash
# Local test harness for the recoverable legacy-checkout migration.
# Uses temporary directories, a real local git repository, and simulated
# failures (failpoints, a failing rsync stub, low disk space). It does not
# emulate SELinux, ownership changes, or a real Oracle Linux host.
set -Eeuo pipefail

# Do not read the developer's global/system Git config. Use a fixed fictional identity.
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME="Trust Nobody Test"
export GIT_AUTHOR_EMAIL="trust-nobody-test@example.invalid"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/tn-migration-test.XXXXXX")"
cleanup() {
  local rc=$?
  rm -rf "$WORK"
  if [ "$rc" -ne 0 ]; then
    echo "Migration harness exited with code ${rc}: ${PASS:-0} passed, ${FAIL:-0} failed." >&2
  fi
  exit "$rc"
}
trap cleanup EXIT

PASS=0
FAIL=0
OUT="${WORK}/out.log"
pass() { PASS=$((PASS + 1)); echo "ok - migration: $*"; }
fail() {
  FAIL=$((FAIL + 1))
  echo "NOT OK - migration: $*" >&2
  if [ -f "$OUT" ]; then tail -n 25 "$OUT" | sed 's/^/    | /' >&2; fi
}
check_eq() {
  if [ "$1" = "$2" ]; then pass "$3"; else echo "  expected: [$2]" >&2; echo "  actual:   [$1]" >&2; fail "$3"; fi
}
check_file() { if [ -e "$1" ]; then pass "$2"; else echo "  missing: $1" >&2; fail "$2"; fi; }
check_no_file() { if [ -e "$1" ] || [ -L "$1" ]; then echo "  unexpected: $1" >&2; fail "$2"; else pass "$2"; fi; }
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
# GNU stat uses -c '%a'. BSD/macOS stat uses -f '%Lp'. Try GNU first because
# GNU stat accepts -f as --file-system, prints a bogus value and still exits 0.
file_mode() {
  local path="$1" mode=""
  if mode="$(stat -c '%a' "$path" 2>/dev/null)" && [ -n "$mode" ]; then
    printf '%s' "$mode"
  else
    stat -f '%Lp' "$path"
  fi
}
# Return the first legacy-checkout backup directory without a find|head pipe
# that could fail with SIGPIPE under pipefail when more than one line exists.
first_backup() {
  local dir
  for dir in "$1"/shared/legacy-checkout-*/; do
    if [ -d "$dir" ]; then
      printf '%s\n' "${dir%/}"
      return 0
    fi
  done
  return 0
}
run() {
  set +e
  "$@" >"$OUT" 2>&1
  RC=$?
  set -e
}

COMMON="${ROOT}/deploy/oracle/common-ol9.sh"
MIGRATE="${ROOT}/deploy/oracle/migrate-lib.sh"

make_legacy() {
  local app="$1"
  rm -rf "$app"
  mkdir -p "$app"
  git init -b trust-nobody "$app" >/dev/null 2>&1
  git -C "$app" config user.email "trust-nobody-test@example.invalid"
  git -C "$app" config user.name "Trust Nobody Test"
  printf 'name: trust-nobody\n' > "$app/package.json"
  printf 'tracked v1\n' > "$app/README.md"
  mkdir -p "$app/src"
  printf 'export const v = 1;\n' > "$app/src/app.ts"
  git -C "$app" add -A
  git -C "$app" commit -m "Initial legacy commit" >/dev/null
  # Uncommitted modification and untracked source file must survive.
  printf 'tracked v2 uncommitted\n' > "$app/README.md"
  printf 'export const untracked = true;\n' > "$app/src/untracked.ts"
  mkdir -p "$app/node_modules/pkg" "$app/dist" "$app/data"
  printf 'junk\n' > "$app/node_modules/pkg/index.js"
  printf 'built\n' > "$app/dist/index.html"
  printf 'sqlite-data-bytes\n' > "$app/data/trust-nobody.db"
  printf 'SECRET=legacy-value\n' > "$app/.env"
  printf 'sentinel\n' > "$app/data/sentinel"
}

# Run migration in a subshell with test-mode paths for one temporary app root.
# shellcheck disable=SC2016
run_migration() {
  local app="$1"; shift
  run env \
    TN_TEST_MODE=1 \
    TN_APP_ROOT="$app" \
    TN_STATE_DIR="${WORK}/state" \
    TN_ENV_FILE="${WORK}/test.env" \
    TN_AUTO_DEPLOY_CONF="${WORK}/test.conf" \
    TN_SYSTEMD_DIR="${WORK}/systemd" \
    TN_LOCK_FILE="${WORK}/deploy.lock" \
    TN_NODE="${TN_NODE:-node}" \
    "$@" \
    bash -c 'set -Eeuo pipefail; source "$1"; source "$2"; migrate_legacy_layout' _ "$COMMON" "$MIGRATE"
}

# ---------- 1. Successful migration preserves everything ----------
APP1="${WORK}/legacy-ok"
make_legacy "$APP1"
run_migration "$APP1"
check_eq "$RC" "0" "successful migration exits 0"
check_file "$APP1/repository/.git/HEAD" "repository git metadata is migrated"
check_eq "$(git -C "$APP1/repository" rev-parse --abbrev-ref HEAD)" "trust-nobody" "migrated repository keeps its branch"
check_eq "$(git -C "$APP1/repository" status --porcelain | sort | tr '\n' ';')" " M README.md;?? src/untracked.ts;" "uncommitted modification and untracked source survive"
check_eq "$(cat "$APP1/repository/README.md")" "tracked v2 uncommitted" "uncommitted tracked content is preserved"
check_file "$APP1/repository/src/untracked.ts" "untracked source file is preserved"
check_no_file "$APP1/repository/.env" "legacy .env is not copied into the repository"
check_no_file "$APP1/repository/data" "legacy data is not copied into the repository"
check_no_file "$APP1/repository/node_modules" "node_modules is not copied into the repository"
check_eq "$(cat "$APP1/shared/legacy-data/trust-nobody.db")" "sqlite-data-bytes" "legacy data is preserved in shared/legacy-data"
check_eq "$(cat "$APP1/shared/legacy.env")" "SECRET=legacy-value" "legacy .env is preserved in shared/legacy.env"
check_eq "$(file_mode "$APP1/shared/legacy.env")" "600" "legacy .env backup is mode 600"
BACKUPS1="$(find "$APP1/shared" -maxdepth 1 -type d -name 'legacy-checkout-*' | wc -l | tr -d ' ')"
check_eq "$BACKUPS1" "1" "one legacy-checkout backup directory exists"
BACKUP1="$(first_backup "$APP1")"
check_file "$BACKUP1/.git/HEAD" "backup contains the original .git directory"
check_file "$BACKUP1/data/trust-nobody.db" "backup contains the original data directory"
check_file "$BACKUP1/.env" "backup contains the original .env file"
check_file "$BACKUP1/node_modules/pkg/index.js" "backup contains the original node_modules"
check_file "$BACKUP1/dist/index.html" "backup contains the original dist directory"
check_no_file "$APP1/.git" "old top-level .git was moved out of the layout root"
check_no_file "$APP1/data" "old top-level data was moved out of the layout root"
check_no_file "$APP1/.migration-journal" "migration journal is removed after completion"
check_eq "$(find "$APP1" -maxdepth 1 -name '.migration-repo.*' | wc -l | tr -d ' ')" "0" "no staging directories remain after completion"

# Rerun is idempotent and does not replace existing backups.
run_migration "$APP1"
check_eq "$RC" "0" "rerun after successful migration exits 0"
check_contains "$(cat "$OUT")" "Release layout already present" "rerun detects the existing layout"
check_eq "$(find "$APP1/shared" -maxdepth 1 -type d -name 'legacy-checkout-*' | wc -l | tr -d ' ')" "1" "rerun creates no second backup"
check_eq "$(cat "$APP1/shared/legacy-data/sentinel")" "sentinel" "existing legacy data backup content stays intact on rerun"

# ---------- 2. Low disk space refuses before touching the checkout ----------
APP2="${WORK}/legacy-lowdisk"
make_legacy "$APP2"
run_migration "$APP2" TN_MIGRATION_FREE_MB=10 TN_MIGRATION_REQUIRED_MB=500
check_eq "$RC" "1" "low disk space aborts migration"
check_contains "$(cat "$OUT")" "Not enough free disk space" "low disk failure gives a clear message"
check_file "$APP2/.git/HEAD" "low disk leaves original checkout intact"
check_file "$APP2/data/trust-nobody.db" "low disk leaves original data intact"
check_no_file "$APP2/repository" "low disk creates no repository"
check_no_file "$APP2/shared/legacy-data" "low disk copies no data"
check_no_file "$APP2/shared/.migration-journal" "low disk writes no migration journal"

# ---------- 3. Failed rsync copy leaves the original untouched; rerun works ----------
RSYNC_FAIL="${WORK}/rsync-fail"
cat > "$RSYNC_FAIL" <<'EOF'
#!/usr/bin/env bash
for a in "$@"; do dest="$a"; done
mkdir -p "$dest/.git"
printf 'partial\n' > "$dest/partial-file"
printf 'simulated disk full during rsync\n' >&2
exit 1
EOF
chmod +x "$RSYNC_FAIL"
APP3="${WORK}/legacy-rsync-fail"
make_legacy "$APP3"
run_migration "$APP3" TN_RSYNC="$RSYNC_FAIL"
check_eq "$RC" "1" "failed repository copy aborts migration"
check_contains "$(cat "$OUT")" "Migration copy failed" "rsync failure gives a clear message"
check_file "$APP3/.git/HEAD" "failed rsync leaves original .git intact"
check_eq "$(cat "$APP3/README.md")" "tracked v2 uncommitted" "failed rsync leaves uncommitted changes intact"
check_file "$APP3/src/untracked.ts" "failed rsync leaves untracked files intact"
check_file "$APP3/data/trust-nobody.db" "failed rsync leaves original data intact"
check_file "$APP3/.env" "failed rsync leaves original .env intact"
check_no_file "$APP3/repository" "failed rsync creates no repository"
check_eq "$(find "$APP3" -maxdepth 1 -name '.migration-repo.*' | wc -l | tr -d ' ')" "0" "failed rsync removes its staging directory"
run_migration "$APP3"
check_eq "$RC" "0" "rerun after failed rsync succeeds"
check_eq "$(cat "$APP3/repository/README.md")" "tracked v2 uncommitted" "rerun preserves uncommitted changes after failed rsync"
check_file "$APP3/repository/src/untracked.ts" "rerun preserves untracked files after failed rsync"
check_eq "$(find "$APP3/shared" -maxdepth 1 -type d -name 'legacy-checkout-*' | wc -l | tr -d ' ')" "1" "rerun after failed rsync keeps one backup"

# ---------- 4. Interruption after data copy stage leaves original intact ----------
APP4="${WORK}/legacy-data-fail"
make_legacy "$APP4"
run_migration "$APP4" TN_MIGRATION_FAILPOINT=after_data_copy
check_eq "$RC" "1" "simulated interruption during data backup aborts"
check_file "$APP4/data/trust-nobody.db" "data interruption leaves original data intact"
check_no_file "$APP4/shared/legacy-data" "incomplete data staging is not published as legacy-data"
check_eq "$(find "$APP4/shared" -maxdepth 1 -name '.legacy-data.staging.*' | wc -l | tr -d ' ')" "1" "interrupted data staging directory remains for inspection"
check_no_file "$APP4/repository" "data interruption creates no repository"
run_migration "$APP4"
check_eq "$RC" "0" "rerun after data interruption succeeds"
check_eq "$(cat "$APP4/shared/legacy-data/sentinel")" "sentinel" "rerun publishes complete legacy data backup"
check_eq "$(find "$APP4/shared" -maxdepth 1 -name '.legacy-data.staging.*' | wc -l | tr -d ' ')" "0" "rerun removes stale data staging directory"

# ---------- 5. Interruption after copy before promotion; rerun recovers ----------
APP5="${WORK}/legacy-after-copy"
make_legacy "$APP5"
run_migration "$APP5" TN_MIGRATION_FAILPOINT=after_copy
check_eq "$RC" "1" "simulated interruption after copy aborts"
check_no_file "$APP5/repository" "interruption after copy does not promote the repository"
check_eq "$(find "$APP5" -maxdepth 1 -name '.migration-repo.*' | wc -l | tr -d ' ')" "1" "interrupted staging directory remains"
check_file "$APP5/.git/HEAD" "interruption after copy leaves original checkout intact"
run_migration "$APP5"
check_eq "$RC" "0" "rerun after copy interruption succeeds"
check_eq "$(find "$APP5" -maxdepth 1 -name '.migration-repo.*' | wc -l | tr -d ' ')" "0" "rerun cleans stale staging directory"
check_eq "$(cat "$APP5/repository/README.md")" "tracked v2 uncommitted" "rerun after copy interruption preserves uncommitted changes"
check_no_file "$APP5/.git" "rerun after copy interruption moves old .git to backup"

# ---------- 6. Interruption after promotion; rerun finishes moving originals ----------
APP6="${WORK}/legacy-after-promote"
make_legacy "$APP6"
run_migration "$APP6" TN_MIGRATION_FAILPOINT=after_promote
check_eq "$RC" "1" "simulated interruption after promotion aborts"
check_file "$APP6/repository/.git/HEAD" "promoted repository exists after interruption"
check_file "$APP6/.git/HEAD" "original .git still present until backup move completes"
check_file "$APP6/data/trust-nobody.db" "original data still present until backup move completes"
check_file "$APP6/shared/.migration-journal" "migration journal remains for recovery"
check_contains "$(cat "$APP6/shared/.migration-journal")" "state=relocating" "journal records the relocating phase"
check_eq "$(find "$APP6/shared" -maxdepth 1 -type d -name 'legacy-checkout-*' | wc -l | tr -d ' ')" "0" "backup directory is not created before the move phase"
run_migration "$APP6"
check_eq "$RC" "0" "rerun after promotion interruption succeeds"
check_no_file "$APP6/.git" "rerun moves original .git into backup"
check_no_file "$APP6/data" "rerun moves original data into backup"
check_no_file "$APP6/.env" "rerun moves original .env into backup"
check_no_file "$APP6/shared/.migration-journal" "rerun removes the migration journal"
check_eq "$(find "$APP6/shared" -maxdepth 1 -type d -name 'legacy-checkout-*' | wc -l | tr -d ' ')" "1" "rerun reuses the journal backup directory"
BACKUP6="$(first_backup "$APP6")"
check_file "$BACKUP6/.git/HEAD" "recovered backup contains original .git"
check_file "$BACKUP6/data/trust-nobody.db" "recovered backup contains original data"
check_file "$APP6/repository/src/untracked.ts" "promoted repository still has untracked file after recovery"

# ---------- 7. Interruption in the middle of moving entries; rerun resumes ----------
APP7="${WORK}/legacy-mid-move"
make_legacy "$APP7"
run_migration "$APP7" TN_MIGRATION_FAILPOINT=mid_move
check_eq "$RC" "1" "simulated interruption during backup move aborts"
check_contains "$(cat "$APP7/shared/.migration-journal")" "state=relocating" "journal stays in relocating state after mid-move interruption"
check_file "$APP7/repository/.git/HEAD" "repository is intact after mid-move interruption"
run_migration "$APP7"
check_eq "$RC" "0" "rerun after mid-move interruption succeeds"
check_no_file "$APP7/.git" "rerun finishes moving old .git"
check_no_file "$APP7/.env" "rerun finishes moving old .env"
check_no_file "$APP7/data" "rerun finishes moving old data"
check_no_file "$APP7/shared/.migration-journal" "rerun removes journal after resumed move"
check_eq "$(find "$APP7/shared" -maxdepth 1 -type d -name 'legacy-checkout-*' | wc -l | tr -d ' ')" "1" "resumed move uses one backup directory"
BACKUP7="$(first_backup "$APP7")"
check_file "$BACKUP7/.git/HEAD" "resumed backup contains original .git"
check_file "$BACKUP7/data/trust-nobody.db" "resumed backup contains original data"
check_file "$BACKUP7/.env" "resumed backup contains original .env"
check_eq "$(cat "$APP7/shared/legacy-data/trust-nobody.db")" "sqlite-data-bytes" "data backup remains after resume"

# ---------- 8. Existing backups are never deleted or overwritten ----------
APP8="${WORK}/legacy-existing-backup"
make_legacy "$APP8"
mkdir -p "$APP8/shared/legacy-data"
printf 'older-backup\n' > "$APP8/shared/legacy-data/older.db"
printf 'OLD_ENV=keep\n' > "$APP8/shared/legacy.env"
run_migration "$APP8"
check_eq "$RC" "0" "migration succeeds when shared backups already exist"
check_eq "$(cat "$APP8/shared/legacy-data/older.db")" "older-backup" "existing legacy-data backup is not deleted or overwritten"
check_eq "$(cat "$APP8/shared/legacy.env")" "OLD_ENV=keep" "existing legacy.env backup is not overwritten"
check_file "$APP8/repository/src/untracked.ts" "repository still migrated with existing backup present"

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
echo "Migration harness results: ${PASS} passed, ${FAIL} failed."
if [ "$FAIL" -ne 0 ]; then exit 1; fi
