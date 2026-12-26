#!/usr/bin/env bash
# Recoverable, transactional migration of a legacy /opt/trust-nobody git
# checkout into the release layout. Sourced by setup-ol9.sh and by the local
# migration harness. Source common-ol9.sh first.
#
# Safety rules:
#   - The original checkout is never deleted.
#   - Data and .env are copied into shared/ through staging paths and atomic
#     renames. Existing backups are never overwritten or removed.
#   - The repository copy is made in a hidden staging directory and only then
#     promoted with a same-filesystem rename.
#   - A small journal records the backup directory and phase so an
#     interrupted run (copy, promotion or moving legacy entries) resumes
#     safely on the next setup run.
#   - A free-space check happens before anything is written.
# shellcheck shell=bash

MIGRATION_JOURNAL="$SHARED_DIR/.migration-journal"

migration_journal_get() {
  local key="$1" line=""
  [ -f "$MIGRATION_JOURNAL" ] || return 0
  line="$(grep -E "^${key}=" "$MIGRATION_JOURNAL" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  printf '%s' "${line#*=}"
}

migration_journal_set() {
  local key="$1" value="$2" tmp
  mkdir -p "$SHARED_DIR"
  tmp="${MIGRATION_JOURNAL}.tmp.$$"
  if [ -f "$MIGRATION_JOURNAL" ]; then
    grep -v -E "^${key}=" "$MIGRATION_JOURNAL" > "$tmp" || true
  else
    : > "$tmp"
  fi
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  chmod 600 "$tmp" 2>/dev/null || true
  if [ "$TEST_MODE" != "1" ] && [ "$(id -u)" -eq 0 ]; then chown root:root "$tmp" 2>/dev/null || true; fi
  mv -f "$tmp" "$MIGRATION_JOURNAL"
}

migration_failpoint() {
  local name="$1"
  if [ "$TEST_MODE" = "1" ] && [ "${TN_MIGRATION_FAILPOINT:-}" = "$name" ]; then
    die "Simulated migration interruption at failpoint: ${name}"
  fi
}

migration_free_mb() {
  if [ "$TEST_MODE" = "1" ] && [ -n "${TN_MIGRATION_FREE_MB:-}" ]; then
    printf '%s' "$TN_MIGRATION_FREE_MB"
    return 0
  fi
  df -Pk "$APP_ROOT" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }'
}

migration_required_mb() {
  local used_kb
  if [ "$TEST_MODE" = "1" ] && [ -n "${TN_MIGRATION_REQUIRED_MB:-}" ]; then
    printf '%s' "$TN_MIGRATION_REQUIRED_MB"
    return 0
  fi
  used_kb="$(du -sk "$APP_ROOT" 2>/dev/null | awk '{ print $1 }')"
  used_kb="${used_kb:-0}"
  printf '%s' $(( (used_kb + 1023) / 1024 + 128 ))
}

migration_check_disk() {
  local free_mb need_mb
  free_mb="$(migration_free_mb)"
  need_mb="$(migration_required_mb)"
  if [ -z "$free_mb" ]; then
    warn "Cannot determine free disk space for migration; continuing carefully."
    return 0
  fi
  if [ "$free_mb" -lt "$need_mb" ]; then
    die "Not enough free disk space for migration (${free_mb} MiB free, need about ${need_mb} MiB). Free space and rerun setup. The original checkout was not changed."
  fi
}

migration_backup_data() {
  local src="$APP_ROOT/data" dest="$SHARED_DIR/legacy-data" stage
  local src_count dst_count
  if [ ! -d "$src" ]; then return 0; fi
  if [ -e "$dest" ]; then
    log "Existing legacy data backup kept unchanged: $dest"
    return 0
  fi
  stage="$SHARED_DIR/.legacy-data.staging.$$"
  # Remove stale staging copies from an interrupted earlier attempt; the
  # original data and any published legacy-data backup are never touched.
  rm -rf "$SHARED_DIR"/.legacy-data.staging.* "$stage"
  log "Copying legacy data directory to $dest through a staging path"
  if ! cp -a "$src" "$stage"; then
    rm -rf "$stage"
    die "Copying legacy data failed (disk full or permission error). Original data was not changed; free space and rerun setup."
  fi
  migration_failpoint after_data_copy
  src_count="$(find "$src" -type f 2>/dev/null | wc -l | tr -d ' ')"
  dst_count="$(find "$stage" -type f 2>/dev/null | wc -l | tr -d ' ')"
  if [ "$src_count" != "$dst_count" ]; then
    rm -rf "$stage"
    die "Legacy data copy verification failed (source files: ${src_count}, copy: ${dst_count}). Original data was not changed."
  fi
  if [ -e "$dest" ]; then
    rm -rf "$stage"
  else
    mv "$stage" "$dest" || { rm -rf "$stage"; die "Could not finalize legacy data backup at $dest. Original data was not changed."; }
  fi
  if [ "$TEST_MODE" != "1" ]; then
    chown -R root:root "$dest"
    chmod -R go-rwx "$dest"
  fi
  log "Legacy data preserved at $dest"
}

migration_backup_env() {
  local src="$APP_ROOT/.env" dest="$SHARED_DIR/legacy.env" stage
  if [ ! -f "$src" ]; then return 0; fi
  if [ -e "$dest" ]; then
    log "Existing legacy .env backup kept unchanged: $dest (root-only)"
    return 0
  fi
  stage="$SHARED_DIR/.legacy.env.staging.$$"
  rm -f "$SHARED_DIR"/.legacy.env.staging.* "$stage"
  if [ "$TEST_MODE" = "1" ]; then
    if ! (umask 077; cp "$src" "$stage"); then
      rm -f "$stage"
      die "Copying legacy .env failed. Original .env was not changed."
    fi
  else
    if ! (umask 077; install -m 600 -o root -g root "$src" "$stage"); then
      rm -f "$stage"
      die "Copying legacy .env failed. Original .env was not changed."
    fi
  fi
  if [ -e "$dest" ]; then
    rm -f "$stage"
  else
    mv "$stage" "$dest" || { rm -f "$stage"; die "Could not finalize legacy .env backup at $dest. Original .env was not changed."; }
  fi
  log "Legacy .env preserved at $dest (root-only)"
}

# Move every original top-level entry (old .git, node_modules, configuration
# files, original data and .env) into the backup directory. The new layout
# names are never moved. Rerunning after an interruption moves what remains.
migration_move_legacy_entries() {
  local backup="$1" entry base target suffix
  local entries=() moved=0
  [ -d "$backup" ] || mkdir -p "$backup"
  while IFS= read -r -d '' entry; do
    entries+=("$entry")
  done < <(find "$APP_ROOT" -mindepth 1 -maxdepth 1 -print0)
  for entry in "${entries[@]}"; do
    base="$(basename "$entry")"
    case "$base" in
      repository|releases|shared|current|previous|.migration-repo.*|repository.migrating.*) continue ;;
    esac
    target="$backup/$base"
    if [ -e "$target" ] || [ -L "$target" ]; then
      suffix="recovered-$(date -u +%Y%m%dT%H%M%SZ)-$$"
      target="$backup/${base}.${suffix}"
    fi
    if ! mv "$entry" "$target"; then
      die "Could not move legacy entry '${base}' into ${backup}. The entry is still at ${entry}; the backup is intact. Fix the error and rerun setup to resume."
    fi
    moved=$((moved + 1))
    migration_failpoint mid_move
  done
  if [ "$moved" -gt 0 ]; then
    log "Moved ${moved} legacy top-level entry/entries into $backup"
  fi
}

migration_finalize() {
  local backup="$1"
  if [ "$TEST_MODE" != "1" ]; then
    chown -R "${DEPLOY_USER}:${DEPLOY_GROUP}" "$REPO_DIR"
    chmod -R u+rwX,go+rX,go-w "$REPO_DIR"
    chown root:root "$backup"
    chmod 700 "$backup"
    if [ -f "$SHARED_DIR/legacy.env" ]; then
      chown root:root "$SHARED_DIR/legacy.env"
      chmod 600 "$SHARED_DIR/legacy.env"
    fi
    if [ -f "$MIGRATION_JOURNAL" ]; then
      chown root:root "$MIGRATION_JOURNAL" 2>/dev/null || true
      chmod 600 "$MIGRATION_JOURNAL" 2>/dev/null || true
    fi
  fi
}

# Handle an old-style partial migration that left the original entries next
# to repository/ without a journal. Nothing is deleted; leftovers are moved.
migration_finish_leftovers() {
  local ts backup entry base
  local leftovers=()
  while IFS= read -r -d '' entry; do
    base="$(basename "$entry")"
    case "$base" in
      repository|releases|shared|current|previous|.migration-repo.*|repository.migrating.*) continue ;;
    esac
    leftovers+=("$entry")
  done < <(find "$APP_ROOT" -mindepth 1 -maxdepth 1 -print0)
  if [ "${#leftovers[@]}" -eq 0 ]; then return 0; fi
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  backup="$SHARED_DIR/legacy-checkout-recovered-$ts"
  mkdir -p "$backup"
  warn "Found legacy entries next to ${REPO_DIR}; moving them into ${backup} (nothing is deleted)."
  migration_move_legacy_entries "$backup"
  migration_finalize "$backup"
  log "Legacy leftovers preserved at $backup"
}

migrate_legacy_layout() {
  local ts backup stage=""
  if [ -d "$REPO_DIR/.git" ]; then
    ensure_layout_dirs
    if [ -f "$MIGRATION_JOURNAL" ]; then
      backup="$(migration_journal_get backup_dir || true)"
      if [ -z "$backup" ]; then
        backup="$SHARED_DIR/legacy-checkout-recovered-$(date -u +%Y%m%dT%H%M%SZ)"
      fi
      log "Resuming an interrupted legacy layout migration (backup: $backup)"
      mkdir -p "$backup"
      migration_move_legacy_entries "$backup"
      migration_finalize "$backup"
      migration_journal_set state "done"
      rm -f "$MIGRATION_JOURNAL"
      log "Migration recovery complete. Uncommitted changes remain in $REPO_DIR."
    else
      migration_finish_leftovers
      log "Release layout already present: repository at $REPO_DIR"
    fi
    return 0
  fi

  if [ ! -d "$APP_ROOT/.git" ]; then
    die "No git repository found at $REPO_DIR (or legacy $APP_ROOT). As ${DEPLOY_USER}, clone https://github.com/muizzzafar11/trust-nobody into $REPO_DIR, then rerun setup."
  fi

  log "Migrating the existing checkout at $APP_ROOT into the release layout"
  migration_check_disk

  # No repository exists at this point, so any staging directory is a leftover
  # from an interrupted copy; the original checkout is still intact.
  rm -rf "$APP_ROOT"/.migration-repo.* "$APP_ROOT"/repository.migrating.* 2>/dev/null || true

  if [ "$TEST_MODE" != "1" ]; then
    if "$SYSTEMCTL_CMD" is-active --quiet "$SERVICE" 2>/dev/null; then
      log "Stopping ${SERVICE} for the one-time directory migration"
      "$SYSTEMCTL_CMD" stop "$SERVICE" || warn "Could not stop ${SERVICE}; continuing carefully."
    fi
  fi

  ensure_layout_dirs
  if [ "$TEST_MODE" != "1" ]; then
    chown root:root "$RELEASES_DIR" "$SHARED_DIR" "$STATE_DIR" 2>/dev/null || true
    chmod 755 "$RELEASES_DIR" "$SHARED_DIR" 2>/dev/null || true
  fi

  if [ -f "$MIGRATION_JOURNAL" ]; then
    ts="$(migration_journal_get ts || true)"
    backup="$(migration_journal_get backup_dir || true)"
  else
    ts=""
    backup=""
  fi
  if [ -z "$ts" ]; then ts="$(date -u +%Y%m%dT%H%M%SZ)"; fi
  if [ -z "$backup" ]; then
    backup="$SHARED_DIR/legacy-checkout-$ts"
    if [ -e "$backup" ]; then backup="${backup}-$$"; fi
    migration_journal_set ts "$ts"
    migration_journal_set backup_dir "$backup"
    migration_journal_set state copying
  fi
  if [ "$(migration_journal_get state || true)" != "copying" ]; then
    migration_journal_set state copying
  fi

  # 1. Preserve data and configuration (atomic staging copies, never delete
  #    an existing backup).
  migration_backup_data
  migration_backup_env
  migration_failpoint after_backups

  # 2. Copy the repository, including .git and uncommitted/untracked source.
  stage="$APP_ROOT/.migration-repo.$$"
  rm -rf "$stage"
  mkdir -p "$stage"
  chmod 700 "$stage" 2>/dev/null || true
  log "Copying repository and uncommitted changes into a staging directory"
  if ! "$RSYNC_CMD" -a \
    --exclude 'repository' --exclude 'repository.migrating.*' --exclude '.migration-repo.*' \
    --exclude 'releases' --exclude 'shared' --exclude 'current' --exclude 'previous' \
    --exclude 'node_modules' --exclude 'dist' --exclude 'test-results' \
    --exclude 'playwright-report' --exclude 'data' --exclude '.env' --exclude 'coverage' \
    "$APP_ROOT"/ "$stage"/; then
    rm -rf "$stage"
    die "Migration copy failed (disk full, permission or rsync error). The original checkout was not changed; fix the error and rerun setup."
  fi
  if [ ! -d "$stage/.git" ] || [ ! -f "$stage/.git/HEAD" ]; then
    rm -rf "$stage"
    die "Migration copy is missing a valid .git directory. The original checkout was not changed."
  fi
  if [ "$TEST_MODE" != "1" ]; then
    chown -R "${DEPLOY_USER}:${DEPLOY_GROUP}" "$stage"
    chmod -R u+rwX,go+rX,go-w "$stage"
  fi
  migration_failpoint after_copy

  # 3. Promote the staged copy atomically.
  if [ -e "$REPO_DIR" ]; then
    rm -rf "$stage"
    die "Refusing to replace existing ${REPO_DIR}; remove or inspect it, then rerun setup."
  fi
  if ! mv "$stage" "$REPO_DIR"; then
    rm -rf "$stage"
    die "Could not promote staged repository into ${REPO_DIR}. The original checkout was not changed."
  fi
  migration_journal_set state relocating
  migration_failpoint after_promote

  # 4. Move the original entries into the safety backup. The backup is kept
  #    even if this step is interrupted; rerunning resumes it.
  mkdir -p "$backup"
  migration_move_legacy_entries "$backup"
  migration_finalize "$backup"
  migration_journal_set state "done"
  rm -f "$MIGRATION_JOURNAL"

  log "Legacy checkout backup kept at $backup"
  if repo_is_shallow; then
    log "Fetching full git history so release ancestry checks work"
    as_deploy env GIT_TERMINAL_PROMPT=0 "$GIT_CMD" -C "$REPO_DIR" fetch --unshallow origin \
      || warn "Could not unshallow the repository. Auto-deploy needs full history; run git fetch --unshallow as ${DEPLOY_USER}."
  fi
  log "Migration complete. Uncommitted changes were preserved in $REPO_DIR."
  return 0
}
