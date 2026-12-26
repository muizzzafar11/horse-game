# TRUST NOBODY — Oracle Linux 9 Deployment, Release and Security Review

Status date: 2026-12-26. Target: Oracle Cloud Always Free `VM.Standard.E2.1.Micro` (x86_64),
Oracle Linux Server 9.9, 945 MiB RAM, 2.5 GiB swap, one shared AMD OCPU, about 21 GB free
disk, public IP `40.233.114.138`, hostname `trust-nobody-api.duckdns.org`, user `opc`,
application root `/opt/trust-nobody`, repository `https://github.com/muizzzafar11/trust-nobody`,
branch `trust-nobody`, Supabase PostgreSQL (Session pooler), Cloudflare Pages frontend, Caddy
HTTPS reverse proxy, Node.js v22.24.0, npm 10.9.9, Git 2.52.1, Caddy v2.11.9.

Nothing in this document was executed on the Oracle Linux server. All repository changes were
made and checked on the development machine only. The production server was not accessed, and
nothing was committed or pushed. The Ubuntu flow (`deploy/oracle/setup.sh`) is preserved.

## 1. Files

| File | Purpose |
|------|---------|
| `deploy/oracle/common-ol9.sh` | Shared release library: paths, lock, state, history, release build, atomic symlink switch, drain, health checks, rollback-on-failure, approved-tag selection |
| `deploy/oracle/setup-ol9.sh` | Idempotent OL9 setup: packages/Node 22, accounts, safe legacy-checkout migration, initial release, env file with `DEPLOY_TOKEN`, hardened systemd unit and limits, auto-deploy service/timer/config, firewalld, Caddy, SELinux check, health/CORS/internal/secret/ownership checks |
| `deploy/oracle/release-ol9.sh` | Manual release deployment for a ref, commit or tag (fetch, build in isolation, drain, atomic switch, health check, automatic rollback on failure) |
| `deploy/oracle/update-ol9.sh` | Backward-compatible wrapper that calls `release-ol9.sh --ref origin/trust-nobody` |
| `deploy/oracle/rollback-ol9.sh` | Roll back to previous or a prepared commit/tag, list releases/history; health check, recovery, exit codes |
| `deploy/oracle/status-ol9.sh` | Read-only status: active/previous release, prepared releases, history, auto-deploy config/state, timer, service resources, local and HTTPS health, drain status |
| `deploy/oracle/auto-deploy-ol9.sh` | Pull-based deployment checker run by the timer; selects approved tags, blocks failed/rolled-back releases, supports `--retry` |
| `deploy/oracle/trust-nobody.service` | Hardened unit shared with Ubuntu; `WorkingDirectory=/opt/trust-nobody/current`, `ExecStart=/usr/bin/node --import tsx src/server/index.ts` |
| `deploy/oracle/trust-nobody-autodeploy.service` | Oneshot root deployment service with its own memory/CPU limits, low CPU/IO priority and high OOM score |
| `deploy/oracle/trust-nobody-autodeploy.timer` | Timer template; interval rendered from `AUTO_DEPLOY_INTERVAL` (default every 5 minutes) |
| `deploy/oracle/Caddyfile` | HTTPS reverse proxy template; blocks `/api/internal/*` with 404, proxies Socket.IO with `flush_interval -1` |
| `.github/workflows/ci.yml` | CI on Node 22: typecheck, build, unit, integration, Playwright E2E, production/dev npm audits, bash syntax, ShellCheck, release harness, Docker build |
| `.github/workflows/release.yml` | Manual production promotion: verifies branch tip + successful CI, waits for `production` environment approval, re-verifies, creates `release-YYYYMMDD-HHMMSS` tag, optional Cloudflare Pages deploy hook |
| `tests/deploy/release-harness.sh` | Local harness with real Git and stubbed npm/curl/systemctl: release switching, failed deployment rollback, rollback recovery, retention, lock contention, tag approval rules |
| `src/server/rooms.ts`, `src/server/index.ts`, `src/server/pgStore.ts` | Draining and internal endpoints; TLS warning for unverified remote connections |
| `tests/integration/drain.test.ts` | Internal endpoint auth/proxy rejection, drain behaviour, running match completion, reconnect, cancel/resume |
| `docs/DEPLOY_ORACLE_OL9.md` | This document |

## 2. Release architecture (Phase B)

### 2.1 Directory layout

```
/opt/trust-nobody/
  repository/              git checkout owned by the deployment user (opc); never modified by a deploy
  releases/<commit-sha>/   isolated prepared releases with production dependencies (node_modules)
  current -> releases/<active-sha>      root-owned symlink, switched atomically
  previous -> releases/<previous-sha>   root-owned symlink
  shared/                  deploy-history.log, legacy data/env and legacy-checkout-* backups
/var/lib/trust-nobody/auto-deploy.state   root-only state (last check/attempt/ok/failed/blocked markers)
/var/lib/trust-nobody/                    trustnobody home dir (no login), not used for application data
/var/cache/trust-nobody/npm/              npm cache owned by opc, mode 750
/var/lock/trust-nobody-deploy.lock.d/     atomic mkdir deployment lock with stale-PID recovery
/etc/trust-nobody.env                     root:root 600 runtime environment and DEPLOY_TOKEN
/etc/trust-nobody-ca.crt                  Supabase CA certificate, root:root 644
/etc/trust-nobody-autodeploy.conf         root:root 644 auto-deploy settings
/etc/systemd/system/trust-nobody.service, trust-nobody.service.d/10-limits.conf
/etc/systemd/system/trust-nobody-autodeploy.service, trust-nobody-autodeploy.timer
/var/backups/trust-nobody/setup-<UTC>/    backups of replaced systemd/Caddy/env/CA files
```

Ownership and permissions:

- `/opt/trust-nobody`, `releases`, `shared`, `current`, `previous` and the state/history files
  are root-owned; top-level `755`; `current` and `previous` are root-owned symlinks.
- `repository` and each release directory are owned by the deployment account (`opc`, group
  `opc`). Releases are normalized to `u+rwX,go+rX,go-w`, so the runtime account `trustnobody`
  can read and execute but cannot modify them. The service never writes in the code tree.
- Dependencies are installed only as `opc` via `runuser`. Root never runs `npm`. The npm cache
  lives outside the release directories and is owned by `opc`.
- Production environment, CA certificate, history, state, deployment backups and DB data are
  never inside a release directory. The trusted archive from `git archive` extracts only tracked
  files at the commit SHA.

### 2.2 Safe migration of the existing checkout

The current server has a legacy checkout directly at `/opt/trust-nobody`. `setup-ol9.sh` first
copies its own bundle (all `deploy/oracle/*.sh`, unit, timer, Caddyfile templates) to a temporary
directory so moving the checkout cannot break the running script. Then it:

1. Takes the deployment lock.
2. Stops `trust-nobody` if it is active (one-time migration only).
3. Copies `/opt/trust-nobody/data` to `shared/legacy-data` and `/opt/trust-nobody/.env` to
   `shared/legacy.env` (root-only, mode 600) when they exist.
4. Copies the legacy checkout, including `.git`, tracked files and **uncommitted/untracked
   source changes**, with `rsync -a` into a temporary `repository.migrating.<pid>`, excluding
   only `node_modules`, `dist`, `test-results`, `playwright-report`, `coverage`, `data`, `.env`
   and the new layout names. It checks that `.git` exists before replacing anything.
5. Renames the copy to `/opt/trust-nobody/repository`.
6. Moves every other original top-level entry (old `.git`, `node_modules`, old configuration
   files, and the original `data`/`.env` copies) into
   `shared/legacy-checkout-<UTC timestamp>/` (root-only, mode 700). Nothing from the old
   checkout is deleted by migration.
7. Sets root ownership on the layout directories and `opc` ownership on `repository`.
8. If the repository is shallow, runs `git fetch --unshallow origin` as `opc` so tag ancestry
   checks work later (warns if this fails).
9. Warns and prints `git status --porcelain` when uncommitted changes exist. They are preserved
   in `repository` but **not deployed**: releases are always built from committed SHAs. Commit
   and push those changes, then deploy them as a release.

The old `/var/lib/trust-nobody/deps.sha256` stamp is no longer used after migration and can be
removed manually. A rerun after migration detects `repository/.git` and does not migrate again.

### 2.3 Preparing a release

`release-ol9.sh` / `auto-deploy-ol9.sh` call `build_release`:

1. Check free space (`MIN_FREE_MB`, default 512 MiB); prune old releases first if needed.
2. Extract tracked files at the exact commit with `git archive <sha> | tar -x` into
   `releases/.build-<sha>-<pid>`. The active release and the `repository` working tree are not
   modified.
3. Verify `package.json` and `package-lock.json` exist.
4. Run `npm ci --omit=dev --no-audit --no-fund --prefer-offline` as `opc` with
   `NODE_OPTIONS=--max-old-space-size=256`. If `tsx` is not in `dependencies` (older commits),
   use `--include=dev` as a compatibility fallback. If `npm ci` fails, install only missing
   native build tools (`gcc`, `gcc-c++`, `make`, `python3`) with `dnf` and retry once.
5. Confirm `node_modules/tsx` exists.
6. Validate the release by importing `src/server/index.ts` with `node --import tsx` as `opc`
   (skipped in the local stub harness via `TN_VALIDATE_RELEASE=0`; always on in production).
7. Normalize permissions, remove `.build-*` on failure, then rename into `releases/<sha>`.
8. An already prepared release (directory present with `package.json` and `node_modules/tsx`) is
   reused without `npm ci`, including after a lock timeout or explicit retry.

### 2.4 Activation, health check and automatic rollback

`deploy_release` in `common-ol9.sh`:

1. If the target SHA is already active, update state and return success.
2. Build the release (above). A build failure leaves the running service untouched and records a
   failed tag/SHA.
3. Request a graceful drain (Section 4) up to `DRAIN_TIMEOUT_SECONDS`.
4. Atomically switch symlinks: `previous -> old current`, then `current -> new release`. The
   symlinks are first created as `releases/<sha>.tmp.$$` and renamed over the target (`mv -Tf`
   on Linux, Node `renameSync` fallback on macOS test runs). Root owns the links.
5. `systemctl restart trust-nobody` (systemd reads `/opt/trust-nobody/current`).
6. Wait for `http://127.0.0.1:8787/api/health` (45 attempts, 1 s apart) and public
   `https://<domain>/api/health` (20 attempts, 2 s apart, skipped when no domain or
   `TN_SKIP_PUBLIC_CHECK=1`). Confirm `current` points to the requested SHA.
7. On failure: log service/Caddy tail, switch `current` back to the old release and restore
   `previous` to its old value, restart and health-check the old release **without reinstalling
   dependencies**, remove the failed release directory, record `failed` in history and set
   failed markers in state. A first-ever release that fails leaves no `current` symlink.
8. On success: append `success` to history, update `LAST_OK_SHA`/`LAST_OK_TAG`, clear failed and
   blocked markers, prune releases.

### 2.5 Retention

`KEEP_RELEASES` defaults to 3. `prune_releases` always keeps the active release, the previous
release and then the newest successful releases from history until three are kept (if the
active and previous are the same, one slot is used). Current/previous symlinks are never
deleted. Storage stays bounded because the server has no `dist/` build of its own (Cloudflare
Pages builds the frontend) and only production dependencies are installed.

### 2.6 Concurrency lock

All of `setup-ol9.sh`, `release-ol9.sh`, `rollback-ol9.sh` and `auto-deploy-ol9.sh` acquire the
same atomic `mkdir` lock at `/run/lock/trust-nobody-deploy.lock.d` with the holder PID written
inside. A second operation exits non-zero with “Another deployment operation is running”.
If the PID in an existing lock directory is gone, the next operation removes the stale lock.
`rollback-ol9.sh --list` and `status-ol9.sh` are read-only and take no lock.

## 3. Dependency security remediation (Phase A)

Before this change (2026-12-26):

- `npm audit --omit=dev`: **6 vulnerabilities** — 2 moderate, 4 high, 0 critical.
- `npm audit` (all): **12 vulnerabilities** — 5 moderate, 4 high, 3 critical.

Upgrades applied (compatible with each other on Node.js 22.12+, no `npm audit fix --force`):

| Package | Before | After | Scope | Main advisories fixed |
|---------|--------|-------|-------|-----------------------|
| `fastify` | 4.29.1 | 5.12.10 | production, direct | DoS in `sendWebStream`, Content-Type validation bypass, `X-Forwarded-*` spoofing, malformed URL schema/validation bypass, auth bypass via async validation |
| `@fastify/static` | 7.0.4 | 11.0.0 | production, direct | Authorization bypass via non-canonical paths, route guard bypass/path traversal; requires Node.js 22.12+ (`require(esm)` for `content-disposition`) |
| `find-my-way` (via Fastify) | old | via 5.12.10 | production, transitive | HTTP/2 DoS; backend does not enable HTTP/2 |
| `zod` | 3.25.76 | 4.6.7 | production, direct | Memory exhaustion validating oversized constrained collections |
| `glob`, `minimatch` (via `@fastify/static`) | old | via 11.0.0 | production, transitive | AbortSignal cancellation bypass / glob amplification |
| `vite` | 5.4.21 | 6.4.6 | dev, direct | Dev-server path traversal, cross-origin script execution, `server.fs.deny` bypass, RCE when dev server is exposed (Vite 6.4.6 supports Node 20.6+; Vite 8 would require 20.19+) |
| `@vitejs/plugin-react` | old | 4.7.0 | dev, direct | Kept compatible with Vite 6 and local Node; plugin-react 5 needs Node 20.19+ |
| `vitest` and related (`tinypool`, `@vitest/mocker`, `vite-node`, `esbuild`) | 2.1.9 | 4.1.12 | dev, direct/transitive | Path traversal/file read, prototype-pollution gadget, mock code injection, esbuild dev-server exposure |

After: `npm audit --omit=dev` reports **0 vulnerabilities**; `npm audit` (including
devDependencies) reports **0 vulnerabilities**. No unresolved advisories remain in either
audit. `package.json` now declares `"engines": { "node": ">=22.12.0" }`; CI and the Oracle VM
use Node.js 22.

Breaking API changes resolved:

- Zod 4 requires an explicit key schema and value schema for records:
  `z.record(z.unknown())` became `z.record(z.string(), z.unknown())` in `src/server/rooms.ts`.
- Vitest 4 removed `poolOptions` from `vitest.config.ts`; it was removed.
- Fastify 5 / `@fastify/static` 11 registration API (`root`, `prefix`, `wildcard: false`,
  `index: false`, explicit `/`, `/index.html`, `/robots.txt`, `/sitemap.xml` routes) is unchanged
  and was exercised by the integration and E2E tests.
- `@fastify/static` 11 and `content-disposition` 3.x require Node.js 22.12+ so CommonJS can
  `require()` ESM. Node 20 shows an `EBADENGINE` warning for `cookie@2.0.2` (via
  `light-my-request`); it is not used in the tested paths on Node 22 and production/CI use Node 22.

Preserved behaviour: gameplay engine, protocol messages, HTTP API shape, PostgreSQL/SQLite
compatibility, and frontend flows pass the unit (72/72), integration (17/17 with PostgreSQL 17),
and Playwright E2E (6/6) suites after the upgrades. One user-visible addition is the
`server_draining` error message in `src/client/net.ts`.

## 4. Multiplayer draining (Phase E)

Draining is implemented in `RoomManager` (`src/server/rooms.ts`) and the Fastify routes in
`src/server/index.ts`:

- `RoomManager` has a `draining` flag. While draining:
  - `quick.play`, `practice.start`, `room.create`, `room.join` for new members, `room.start`
    and `room.rematch` are refused with error `server_draining` (the client shows “Server is
    restarting. Try again in a moment.”).
  - Quick Play auto-start in the ticker is gated.
  - Existing running matches keep their normal timers and finish; existing players can still
    reconnect with their token and receive lobby/state; chat/action handling for an existing
    match is unchanged.
  - `POST /api/internal/drain/cancel` clears the flag and returns to normal operation.
- Internal endpoints on loopback only:
  - `POST /api/internal/drain` → begins draining, returns status.
  - `POST /api/internal/drain/cancel` → cancels draining.
  - `GET /api/internal/status` → `{ draining, activeMatches, activeRooms, lobbies,
    connectedHumans, onlineSockets, time }`.
  - If `DEPLOY_TOKEN` is empty, all three return `404`. Otherwise the caller must present the
    exact token in `x-deploy-token` (constant-time `timingSafeEqual`), the socket peer must be
    loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), and any request carrying
    `x-forwarded-for`, `x-forwarded-host`, `forwarded` or `x-real-ip` is rejected. Wrong or
    missing credentials get `403`. The token is generated with `crypto.randomBytes(32)` during
    setup and stored only in `/etc/trust-nobody.env` (root:root 600). Deployment scripts pass it
    to `curl` through a mode-600 temporary `--config` file, not on the command line, and never
    log it.
  - The Caddy template blocks `/api/internal/*` with `404`. If an existing Caddyfile is kept
    unchanged during setup, public requests still reach the backend but are rejected with `403`
    (proxy headers and loopback check), never executed.
- Deployment flow (`common-ol9.sh:drain_service`): after `DEPLOY_TOKEN` and local health are
  available, `POST /api/internal/drain`; then poll `GET /api/internal/status` every 2 s until
  `activeMatches == 0` or `DRAIN_TIMEOUT_SECONDS` (config, default 180 s, max 1800) expires.
  Build happens before drain, so the drain window is only the switch/restart. If the endpoint is
  unavailable (for example an older active release), the script warns and continues. On timeout
  it warns with the remaining active match count and proceeds.
- Graceful shutdown in `src/server/index.ts`: `SIGTERM`/`SIGINT` call `server.close()`:
  stops the room ticker and keep-alive timer, emits a `toast` to connected clients (“Server is
  restarting. Reconnect in a moment.”), closes Socket.IO and the HTTP server via `io.close`,
  closes Fastify, then closes the PostgreSQL pool (`pool.end()`) or SQLite handle. systemd uses
  `KillSignal=SIGTERM`, `KillMode=mixed`, `TimeoutStopSec=20`.

Unavoidable interruptions and data loss (no zero-downtime claim):

- Rooms, lobbies, quick-play queue, chat, rate-limit counters and in-match state are in memory
  only. A restart always loses all of them; PostgreSQL persists profiles, finished matches,
  achievements and analytics only.
- If players are still in a running match when `DRAIN_TIMEOUT_SECONDS` expires (or on an
  unplanned crash/restart), the restart disconnects them and that match is abandoned, not
  resumed. Socket.IO clients see a disconnect and attempt to reconnect; after a restart their
  old room/session no longer exists, so they return to the lobby/home flow and cannot resume
  that match.
- During the switch and restart, `https://<domain>/api/health` and new connections fail for a
  short period (typically seconds). Socket.IO connections drop and reconnect; new matchmaking is
  refused during drain (and fails during the restart gap).
- The very first migration from the legacy release has no drain endpoint or `DEPLOY_TOKEN`
  in the running process; the script warns and restarts directly. Plan that first migration for
  a quiet period.
- Multiple server processes and zero-downtime rolling restarts are not supported; Redis is not
  used and rooms are not shared between processes.
- Deployment locks prevent two deploys, but they do not coordinate with external operators
  restarting the service manually.

## 5. Rollback and operational scripts (Phase C)

### 5.1 `rollback-ol9.sh`

```
sudo bash /opt/trust-nobody/repository/deploy/oracle/rollback-ol9.sh [OPTIONS]
  --to-previous        Roll back to the release recorded in /opt/trust-nobody/previous (default)
  --to-commit TARGET   Roll back to a prepared release (full/short SHA, tag, or release dir name)
  --list               List available releases, tags, active/previous and recent history
  -h, --help           Show usage
```

Behaviour:

- Requires root and the deployment lock (except `--list`, which is read-only).
- Resolves the target to a full SHA and verifies `releases/<sha>` is prepared
  (`package.json` + `node_modules/tsx`). It never installs dependencies and never touches the
  database. The old release is retained, so rolling forward again is possible with
  `--to-commit` as long as it is not pruned.
- Drains active matches first (same drain as deploy), sets `current -> target` and
  `previous -> old current`, restarts and runs local + public health checks (if a domain is
  configured).
- On success: appends `rollback` to history, updates `LAST_OK_*`, sets `BLOCKED_TAG` and
  `BLOCKED_SHA` to the release that was rolled back from, so the auto-deploy timer does not
  immediately redeploy it. Only a newer approved tag or an explicit `--retry` clears the block.
- If the rollback target fails health checks: logs, restores `current` to the original release
  and `previous` to its old value, records `rollback-failed`, restarts and checks the original
  release. Exit codes:
  - `0` rollback succeeded and healthy.
  - `2` invalid request/target, target not prepared, or no active/previous release.
  - `3` rollback failed health checks; original release restored and healthy.
  - `4` rollback failed and original release is not healthy after recovery (manual recovery
    needed; check `systemctl status trust-nobody` and logs).
- It **never automatically reverses database migrations**. The application creates tables
  idempotently and does not drop or alter existing data; schema changes are additive. A
  rollback deploys older code against the current database, so schema changes must remain
  backward compatible for at least one release. Manual database repair, if ever required, is an
  explicit operator action outside these scripts.

### 5.2 Checking release, history and health

```bash
sudo bash /opt/trust-nobody/repository/deploy/oracle/status-ol9.sh
sudo bash /opt/trust-nobody/repository/deploy/oracle/rollback-ol9.sh --list
readlink -f /opt/trust-nobody/current /opt/trust-nobody/previous
sudo cat /opt/trust-nobody/shared/deploy-history.log
ls -1 /opt/trust-nobody/releases
sudo cat /var/lib/trust-nobody/auto-deploy.state
sudo systemctl status trust-nobody trust-nobody-autodeploy.timer --no-pager
```

History format is tab-separated: UTC time, status (`initial`, `success`, `failed`, `rollback`,
`rollback-failed`), commit SHA, tag or `-`, mode (`setup`, `manual`, `auto`). Logs:
`journalctl -u trust-nobody -f`, `journalctl -u trust-nobody-autodeploy -n 50`,
`journalctl -u caddy -n 50`.

## 6. Automated CI/CD (Phase D)

### 6.1 GitHub Actions CI (`.github/workflows/ci.yml`)

Triggers on push to `main`, `master`, `trust-nobody` and on pull requests. Node.js 22 with npm
cache. Three verification jobs plus Docker:

- `test`: `npm ci`, `npm run typecheck`, `npm run build`, `npm run test:unit`,
  `npm run test:integration`, Playwright Chromium install, `npm run test:e2e`; uploads
  Playwright artifacts on failure.
- `audit`: installs the lockfile without scripts, then
  `npm audit --omit=dev --audit-level=moderate` and `npm audit --audit-level=moderate`.
- `deploy-scripts`: `bash -n` on all Oracle deployment scripts and the harness, ShellCheck `-x`
  on all deployment scripts (including `setup.sh` and the harness), and
  `bash tests/deploy/release-harness.sh`.
- `docker`: builds the Docker image after `test` passes.

CI is not run on tags, so creating a release tag does not trigger another CI run.

### 6.2 Secure promotion (`.github/workflows/release.yml`)

Pull-based, no inbound access to the server:

1. A maintainer merges changes into `trust-nobody` and waits for the CI push run to succeed.
2. In GitHub: **Actions → Release → Run workflow**, branch `trust-nobody`.
3. `verify` job: requires the dispatched ref to be `trust-nobody`; fetches `origin/trust-nobody`;
   requires the workflow SHA to equal the current branch tip (`git merge-base --is-ancestor` is
   also checked); queries the GitHub API (`actions: read`, `GITHUB_TOKEN`) for a completed
   `ci.yml` `push` run on branch `trust-nobody` with `conclusion == "success"` for that exact
   SHA. Fails otherwise.
4. `approve` job: runs in the GitHub Environment **`production`**. Configure required reviewers
   for that environment (and restrict deployment branches to `trust-nobody`) in repository
   settings → **Environments**. The job waits for manual approval. Without configured reviewers
   the environment does not gate anything, so this setting is part of the security boundary.
5. `tag` job (only after approval; least privilege `contents: write`, `actions: read`):
   re-fetches `origin/trust-nobody` and re-checks that the approved SHA is still the tip and
   still has a successful CI push run (so an outdated commit cannot be tagged after the branch
   moves); creates annotated tag `release-YYYYMMDD-HHMMSS` at that SHA and pushes only that tag
   with the workflow-scoped `GITHUB_TOKEN`. No PAT is used.
6. Optional: if repository secret `CLOUDFLARE_PAGES_DEPLOY_HOOK` is set, the same job calls the
   Cloudflare Pages deploy hook to build the production frontend from the same commit (Section
   8).

The server never receives SSH access from GitHub Actions, runs no self-hosted runner, and
stores no GitHub credentials. It only runs `git fetch` over public HTTPS as `opc`.

Limits of the trust model: server eligibility is based on tags pushed to the public Git remote.
Anyone who can push tags to the repository can bypass the workflow. Protect the repository and
`release-*` tags with branch/tag rulesets (restrict force-pushes/deletions and limit who can
create release tags) and keep `production` environment approvals restricted to trusted
reviewers. A tag is considered approved by the server only when it matches
`^release-[0-9]{8}-[0-9]{6}$`.

### 6.3 Pull-based auto-deployment on the server

Components installed by setup:

- `/etc/trust-nobody-autodeploy.conf` (root:root 644):
  ```
  AUTO_DEPLOY_ENABLED=true
  AUTO_DEPLOY_INTERVAL=5min
  DRAIN_TIMEOUT_SECONDS=180
  ```
  `AUTO_DEPLOY_INTERVAL` accepts a systemd time span of the form `<number>s|min|h|d` (for
  example `5min`, `10min`, `1h`). Invalid values fall back to `5min` with a warning.
  `DRAIN_TIMEOUT_SECONDS` accepts 0–1800 (invalid falls back to 180).
- `trust-nobody-autodeploy.service`: `Type=oneshot`, `User=root`,
  `ExecStart=/bin/bash /opt/trust-nobody/repository/deploy/oracle/auto-deploy-ol9.sh`,
  `TimeoutStartSec=900`, `Nice=10`, `IOSchedulingClass=idle`, `MemoryHigh=320M`,
  `MemoryMax=448M`, `MemorySwapMax=1536M`, `CPUQuota=100%`, `TasksMax=192`,
  `OOMScoreAdjust=300`, `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectSystem=full`,
  `ProtectHome=read-only`, `ConditionPathExists` on the script and env file.
- `trust-nobody-autodeploy.timer`: `OnBootSec=2min`,
  `OnUnitActiveSec=__AUTO_DEPLOY_INTERVAL__`, `Unit=trust-nobody-autodeploy.service`,
  `AccuracySec=30s`, `Persistent=false`. Setup renders the placeholder and validates the unit;
  it is enabled and started at the end of setup only when `AUTO_DEPLOY_ENABLED` is true. Setup
  stops the timer while it runs (setup holds the deployment lock).

Each timer run (`auto-deploy-ol9.sh`):

1. Takes the deployment lock. Exits 0 without changes if `AUTO_DEPLOY_ENABLED` is false.
2. Dies if the repository is shallow (ancestry cannot be trusted; use
   `fetch --unshallow`).
3. Runs `git fetch --prune --prune-tags --tags origin` as `opc` with `GIT_TERMINAL_PROMPT=0`
   (outgoing HTTPS only). Records `LAST_CHECK`. A fetch failure exits non-zero; no deployment
   happens.
4. Selects the newest `release-YYYYMMDD-HHMMSS` tag (newest first lexicographically) such that:
   - it is strictly newer than the automatic floor;
   - its commit is not equal to the failed/blocked SHA markers;
   - the commit is an ancestor of `origin/trust-nobody` (on the configured branch);
   - it is not the active commit;
   - it is a descendant of the active commit (when the active commit exists in the local repo).
5. Floor behaviour:
   - `LAST_FAILED_TAG` is set on every failed manual or automatic deployment (npm failure,
     health check failure, etc.). A timer run considers only tags strictly greater than the
     newest of `LAST_FAILED_TAG` and `BLOCKED_TAG`. Thus a failed tag is not retried on the next
     5-minute tick; a newer approved tag supersedes it. An explicit retry clears failed and
     blocked markers: `sudo bash .../auto-deploy-ol9.sh --retry` or
     `sudo bash .../release-ol9.sh --retry`.
   - A successful manual rollback sets `BLOCKED_TAG` (the tag rolled back from, or the newest
     tag when the old commit had none) and `BLOCKED_SHA` (the rolled-back commit). The timer
     therefore leaves the rolled-back release in place. A strictly newer approved tag supersedes
     the block; an explicit retry redeploys the rolled-back release (use with care).
   - A successful deployment clears `LAST_FAILED_*` and `BLOCKED_*`.
6. If a candidate exists, records `LAST_ATTEMPT_TAG` and calls `deploy_release` with mode
   `auto` (same build, drain, symlink switch, health check, rollback-on-failure logic). Exit 0
   on success or nothing to do, 1 on fetch/deployment failure. The failed tag remains blocked
   for the next timer runs.
7. Tags pointing at commits not on `origin/trust-nobody` are skipped with a warning. Tags on
   other branches are never deployed. Tags that are not descendants of the active commit
   (history rewrite or rollback to an older line) are skipped.

### 6.4 Enabling and disabling automatic deployment

```bash
# Disable (both the timer and the config flag):
sudo systemctl disable --now trust-nobody-autodeploy.timer
sudo sed -i 's/^AUTO_DEPLOY_ENABLED=.*/AUTO_DEPLOY_ENABLED=false/' /etc/trust-nobody-autodeploy.conf

# Enable (config flag first, then timer):
sudo sed -i 's/^AUTO_DEPLOY_ENABLED=.*/AUTO_DEPLOY_ENABLED=true/' /etc/trust-nobody-autodeploy.conf
sudo systemctl enable --now trust-nobody-autodeploy.timer

# Change the check interval or drain timeout, then re-render and validate the timer:
sudo sed -i 's/^AUTO_DEPLOY_INTERVAL=.*/AUTO_DEPLOY_INTERVAL=10min/' /etc/trust-nobody-autodeploy.conf
sudo sed -i 's/^DRAIN_TIMEOUT_SECONDS=.*/DRAIN_TIMEOUT_SECONDS=300/' /etc/trust-nobody-autodeploy.conf
sudo bash /opt/trust-nobody/repository/deploy/oracle/setup-ol9.sh   # press Enter to accept existing values
sudo systemctl show trust-nobody-autodeploy.timer -p NextElapseUSecRealtime --value
```

The flag is checked at every timer run, so setting it to `false` makes the timer a no-op even
if the timer unit remains enabled. `systemctl disable --now` stops the timer immediately.
Rerunning setup preserves existing environment values (press Enter for each prompt), keeps an
existing Caddy configuration, and restarts the timer according to the config.

### 6.5 Cloudflare Pages coordination

Frontend settings (Cloudflare Dashboard → Workers & Pages → Pages → project → Settings):

- Git repository `https://github.com/muizzzafar11/trust-nobody`, production branch
  `trust-nobody`.
- Framework preset **None**; build command `npm run build`; output directory `dist`;
  `NODE_VERSION=22`; `VITE_SERVER_URL=https://trust-nobody-api.duckdns.org`.
- Optional `PUBLIC_URL` for a custom domain; otherwise Cloudflare's `CF_PAGES_URL` fills
  canonical/Open Graph tags and writes `robots.txt`, `sitemap.xml`, `_redirects`.

Coordination with backend releases:

- The Pages production branch can build on every push, before the approved backend tag is
  deployed. Keep HTTP/API and Socket.IO protocol changes backward compatible for at least one
  backend release so an early frontend build cannot break against the older backend. Do not let
  frontend code depend on a new backend route until the approved tag that adds it is deployed.
- The preferred release sequence is: merge to `trust-nobody` → CI passes → run the Release
  workflow → approve `production` → tag is pushed → configure a Cloudflare Pages deploy hook
  URL as the GitHub secret `CLOUDFLARE_PAGES_DEPLOY_HOOK`. The tag job calls the hook after
  creating the approved tag; the hook builds the production branch, which the workflow verified
  to be the same commit. The server timer then deploys the backend from that tag. If the secret
  is absent, trigger the Pages production deploy for the approved commit manually after the
  backend tag is deployed.
- Cloudflare Pages preview deployments (pull requests / non-production branches) stay on
  preview URLs and only affect the backend if their origin is added to `ALLOWED_ORIGINS`
  (do not add preview origins to production unless needed). Never set `ALLOWED_ORIGINS=*` in
  production.
- A Pages deploy hook is free; no paid infrastructure is introduced. No Cloudflare credentials
  are stored on the Oracle server.

## 7. Resource limits and security review (Phase F)

### 7.1 Systemd limits on the 945 MiB / 2.5 GiB swap / 1 shared OCPU VM

`trust-nobody.service.d/10-limits.conf`:

| Setting | Value | Reason |
|---------|-------|--------|
| `MemoryHigh` | `384M` | Soft throttle starting around 40% of usable RAM; leaves room for OS, Caddy, SSH and deployment |
| `MemoryMax` | `512M` | Hard limit for the game; above the measured idle game footprint (typically ~100–200 MiB for this Node app) with headroom for room state, while keeping the host responsive |
| `MemorySwapMax` | `1024M` | Lets the game spill idle pages to the 2.5 GiB swap instead of being OOM-killed during a pressure spike; bounded |
| `CPUQuota` | `120%` | About 1.2 of 2 hardware threads on the shared AMD OCPU; the Node event loop gets priority over the Nice 10 deployment job |
| `OOMScoreAdjust` | `-200` | Prefer to kill the deployment job, not the live game, if memory is exhausted |

`trust-nobody-autodeploy.service`:

| Setting | Value | Reason |
|---------|-------|--------|
| `MemoryHigh` | `320M` | Soft throttle for `npm ci`/Git during a check |
| `MemoryMax` | `448M` | Hard limit for deployment work; together with the app’s 512M limit, simultaneous peaks can exceed 945 MiB only by swapping (both have swap limits) or by killing the deployment job first |
| `MemorySwapMax` | `1536M` | Allows npm/Git to use swap during dependency installation |
| `CPUQuota` | `100%` | One full CPU share; `Nice=10` and `IOSchedulingClass=idle` keep the live game responsive |
| `TasksMax` | `192` | Enough for npm/node worker threads, below system-wide pressure |
| `OOMScoreAdjust` | `300` | Kernel prefers killing deployment work if memory runs out; the game keeps running and the failed release is recorded/blocked |
| `npm ci` heap | `NODE_OPTIONS=--max-old-space-size=256` (import validation 192 MiB) | Keeps V8 heap bounded within the service limit |

Important caveats:

- The combined hard limits (512M + 448M = 960M) are above usable RAM. Normal usage is well
  below both; if both peak together the host relies on the 2.5 GiB swap and the OOM score
  preference. The deployment service is killed before the game. This is intentional to protect
  live matches, not a guarantee that no slowdown occurs.
- These values are a reasoned baseline, not measured on the Oracle VM. Observe
  `systemctl show trust-nobody -p MemoryCurrent -p MemoryPeak -p MemoryHigh -p MemoryMax -p MemorySwapCurrent`
  and `journalctl -k | grep -i oom` during the first real traffic. Raise limits together with
  `ROOM_MAX` only after measuring; `ROOM_MAX=50` remains an initial untested value
  (`FAST_MATCHES=false`, `ANALYTICS_ENABLED=true`).
- Deployment build and switching happen while the game is still serving; `npm ci` runs before
  the switch and is throttled by the deployment cgroup. A build failure kills only the
  deployment job and keeps the active release.

### 7.2 Preserved security configuration

- **SELinux:** never disabled or set permissive. Setup only reads `getenforce`; if `httpd_t`
  is Caddy’s domain it enables the persistent boolean `httpd_can_network_connect` (the standard
  allowed path for a web server to reach `127.0.0.1:8787`). If Caddy runs unconfined (usual for
  the COPR Caddy binary), no change is made. Runtime files are under `/opt/trust-nobody`,
  readable to `trustnobody` under default labels; no policy reload or label change is done.
- **firewalld:** never disabled. Setup checks it is running, adds only missing `http`/`https`
  services, removes any `8787/tcp` permanent rule, never edits `ssh`, and verifies active http/
  https allowed and 8787 not open.
- **SSH, Oracle VCN, RPCBind, kdump, swap, OS packages:** setup does not change them.
- **Backend binding:** `GAME_HOST=127.0.0.1`, `GAME_PORT=8787`; setup verifies with `ss` that
  only loopback listens and no wildcard/public bind exists. Caddy is the only public listener
  on 80/443.
- **Caddy HTTPS and Socket.IO:** existing working Caddy config for the same domain that
  proxies to `127.0.0.1:8787` is kept unchanged after validation; new installs use the template
  with HSTS/`nosniff`/referrer headers, `/api/internal/*` → 404, and
  `reverse_proxy 127.0.0.1:8787 { flush_interval -1 }` which supports WebSocket upgrades.
  Backup, post-install validation, reload, and restore on reload failure are implemented.
- **CORS / Socket.IO origins:** `ALLOWED_ORIGINS` refuses `*` in setup, always includes the
  Pages URL, and validates every origin as `https://...` without path. The API and Socket.IO
  CORS allowlist uses the same list. Setup checks preflight for the Pages origin and rejects a
  random origin.
- **Secrets and files:** `/etc/trust-nobody.env` is root:root 600 with `DATABASE_URL`,
  `DEPLOY_TOKEN`, etc.; CA file root:root 644; backups directory mode 700; secrets never echoed
  or passed on command lines; setup checks `/.env`, `/etc/trust-nobody.env`,
  `/data/trust-nobody.db`, `/trust-nobody.db`, `/.git/config` return no secret content and
  that the public internal endpoint is blocked (403/404). Runtime auth tokens are not logged.
- **TLS to Supabase:** see Section 9. Production setup accepts only `verify` (default) or
  explicit `require`; `auto`/`disable` are rejected in production. `verify` sets
  `rejectUnauthorized: true` and uses Node’s system CAs plus `DATABASE_SSL_CA`; URL SSL
  parameters are stripped so they cannot override the mode. A missing/unreadable CA file fails
  at startup. The app now logs a warning for any remote connection with
  `rejectUnauthorized: false` (`auto`/`require` legacy modes) so verification is never silently
  bypassed. `DATABASE_SSL=require` prints a warning during setup and is an explicit operator
  choice.

## 8. Supabase setup (production PostgreSQL)

1. Create a Supabase project (Free plan) near the Oracle region and save the database password.
2. **Connect → Session pooler** (port `5432`, IPv4-compatible):
   `postgresql://postgres.<project-ref>:<URL-encoded password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
   Do not use `db.<ref>.supabase.co` (IPv6-only for new projects) or port `6543` (transaction
   pooler) for this setup. URL-encode special characters in the password.
3. **Download the database CA certificate:** Supabase Dashboard → Project Settings → Database
   → SSL Configuration → **Download certificate** (`prod-ca-2021.crt`). Supabase’s pooler
   certificate (`*.pooler.supabase.com`) is signed by “Supabase Intermediate 2021 CA”, a
   private CA not in Node’s trust store. Verified TLS requires this file. Copy it to the server
   and install it as root:
   ```bash
   sudo install -m 644 -o root -g root prod-ca-2021.crt /etc/trust-nobody-ca.crt
   ```
   Setup also accepts `TN_DATABASE_CA_FILE=/path/prod-ca-2021.crt`; it validates the PEM,
   installs it at `/etc/trust-nobody-ca.crt` (backing up a changed existing file), and verifies
   ownership/permissions. For Supabase hosts in `verify` mode without a CA file, setup stops
   and explains the download step instead of silently disabling verification.
4. Run `setup-ol9.sh`: writes `DATABASE_SSL=verify` and
   `DATABASE_SSL_CA=/etc/trust-nobody-ca.crt`. Node/pg verifies the chain and hostname
   (`*.pooler.supabase.com`). `DATABASE_SSL=require` remains an explicit
   encrypted-but-unverified fallback (`sudo TN_DATABASE_SSL=require bash ...`), with warnings in
   setup and at runtime.
5. No schema work is needed: on first start `PgStore` creates tables, indexes and row level
   security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`), so only the database owner can read
   or write. The browser never receives a Supabase key. A small `SELECT 1` runs every 6 hours
   to keep the Free project active. The app never drops, truncates or alters existing data.
6. Verify after setup (does not print the password):
   ```bash
   sudo systemctl status trust-nobody --no-pager
   curl -fsS https://trust-nobody-api.duckdns.org/api/health
   sudo journalctl -u trust-nobody -n 50 --no-pager
   curl -fsS 'https://trust-nobody-api.duckdns.org/api/leaderboard?period=all&category=earnings'
   ```

TLS behaviour (`prepareConnection` in `src/server/pgStore.ts`):

| `DATABASE_SSL` | Local host | Remote host |
|----------------|------------|-------------|
| `auto` (app default; legacy) | no TLS | encrypts only, **no** certificate verification, runtime warning logged |
| `verify` (`verify-full`/`verify-ca` aliases) | verified TLS | verified TLS; system CAs plus `DATABASE_SSL_CA` if set |
| `require` | encrypts only, unverified | encrypts only, unverified, runtime warning logged |
| `disable` | no TLS | no TLS (rejected by production setup) |

Any `sslmode`, `sslrootcert`, `sslcert`, `sslkey` or `ssl` query parameter in the URL is stripped
so it cannot silently override the selected mode. An unknown mode or unreadable CA fails at
startup. The CA instructions match the Supabase pooler certificate chain used in the previous
review (private intermediate CA, `prod-ca-2021.crt`).

## 9. Exact initial deployment commands on the Oracle Linux server

After you review, commit and push the changes from the development machine (the assistant did
not commit or push):

```bash
# Development machine (after review):
git add -A
git commit -m "Harden Oracle Linux 9 releases, auto-deploy, draining and dependencies"
git push origin trust-nobody
```

On the Oracle Linux server, as `opc` unless shown with `sudo`:

```bash
# 1. Check the existing legacy checkout and update it to the reviewed commit.
sudo -u opc git -C /opt/trust-nobody status --short
sudo -u opc git -C /opt/trust-nobody fetch origin trust-nobody
sudo -u opc git -C /opt/trust-nobody pull --ff-only origin trust-nobody

# If pull refuses because of local changes, do NOT reset. Review the changes;
# migration preserves uncommitted files in /opt/trust-nobody/repository, but the
# new scripts must be present before setup runs. Commit/stash after review and pull again.

# 2. Make the scripts executable (not required when run with bash).
sudo chmod +x /opt/trust-nobody/deploy/oracle/*.sh

# 3. Check the Supabase CA certificate (already installed if you ran the previous setup).
# If it is missing, copy prod-ca-2021.crt from the Supabase dashboard and install it:
sudo ls -l /etc/trust-nobody-ca.crt
# sudo install -m 644 -o root -g root /tmp/prod-ca-2021.crt /etc/trust-nobody-ca.crt

# 4. Run the idempotent setup from the legacy checkout.
#    It re-executes from a temporary copy, stops the old service, migrates the
#    checkout into /opt/trust-nobody/repository (preserving uncommitted changes
#    and a full legacy backup), builds the first release from repository HEAD,
#    writes /etc/trust-nobody.env with DEPLOY_TOKEN, installs the hardened unit,
#    limits and auto-deploy timer, and verifies health, CORS, loopback bind,
#    internal endpoint protection, secrets and ownership.
#    It asks for the Supabase Session pooler URL with hidden input only if the
#    existing environment has none; other prompts offer existing values as defaults.
cd /opt/trust-nobody
sudo bash deploy/oracle/setup-ol9.sh

# 5. Verify the new layout and services.
sudo bash /opt/trust-nobody/repository/deploy/oracle/status-ol9.sh
sudo bash /opt/trust-nobody/repository/deploy/oracle/rollback-ol9.sh --list
systemctl status trust-nobody trust-nobody-autodeploy.timer --no-pager
systemctl cat trust-nobody
getenforce
sudo firewall-cmd --list-all
ss -ltnp | grep 8787
curl -fsS http://127.0.0.1:8787/api/health
curl -fsS https://trust-nobody-api.duckdns.org/api/health
sudo systemctl list-timers trust-nobody-autodeploy.timer --no-pager
```

Notes:

- If the existing `/etc/trust-nobody.env` did not yet have `DEPLOY_TOKEN`, setup generates one,
  rewrites the env file (backup kept) and restarts the service so the new internal endpoints
  work. The current legacy process has no drain endpoint; migration stops it directly.
- The existing working Caddy configuration for `trust-nobody-api.duckdns.org` is validated and
  kept unchanged (not overwritten). If it has no `/api/internal/*` block, setup prints a warning;
  public internal calls are still rejected with `403` by the backend (token + loopback +
  proxy-header checks). To add the Caddy 404 block from the repository template, merge it
  manually, then run `sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`
  and `sudo systemctl reload caddy`. Backups of replaced files are in
  `/var/backups/trust-nobody/setup-<timestamp>/`.
- The legacy checkout, old `.env`, old `data/` and old `node_modules` remain under
  `/opt/trust-nobody/shared/legacy-checkout-<timestamp>/` and `shared/legacy-data` /
  `shared/legacy.env`. Review them; delete only after confirming nothing is needed. They may
  contain secrets and are root-only.
- `ROOM_MAX=50`, `FAST_MATCHES=false`, verified TLS, loopback binding, the `trustnobody` service
  account, SELinux/firewalld and SSH restrictions are preserved. Watch the first run and the
  logs; OL9 execution is listed as untested in Section 11.

## 10. Future manual updates, rollback and status commands

```bash
# Deploy the latest commit on origin/trust-nobody (fetches as opc, builds isolated release):
sudo bash /opt/trust-nobody/repository/deploy/oracle/release-ol9.sh
# or the compatibility wrapper:
sudo bash /opt/trust-nobody/repository/deploy/oracle/update-ol9.sh

# Deploy a specific approved tag / commit / ref:
sudo bash /opt/trust-nobody/repository/deploy/oracle/release-ol9.sh --tag release-20260101-000001
sudo bash /opt/trust-nobody/repository/deploy/oracle/release-ol9.sh --commit <full-sha>
sudo bash /opt/trust-nobody/repository/deploy/oracle/release-ol9.sh --ref origin/trust-nobody --retry
sudo bash /opt/trust-nobody/repository/deploy/oracle/release-ol9.sh --tag <tag> --no-fetch

# Roll back:
sudo bash /opt/trust-nobody/repository/deploy/oracle/rollback-ol9.sh --list
sudo bash /opt/trust-nobody/repository/deploy/oracle/rollback-ol9.sh --to-previous
sudo bash /opt/trust-nobody/repository/deploy/oracle/rollback-ol9.sh --to-commit <full-or-short-sha-or-tag>

# Status, health, history and state:
sudo bash /opt/trust-nobody/repository/deploy/oracle/status-ol9.sh
sudo cat /opt/trust-nobody/shared/deploy-history.log
sudo cat /var/lib/trust-nobody/auto-deploy.state
readlink -f /opt/trust-nobody/current /opt/trust-nobody/previous
sudo journalctl -u trust-nobody -n 80 --no-pager
sudo journalctl -u trust-nobody-autodeploy -n 80 --no-pager

# Explicit retry of a failed/blocked approved release:
sudo bash /opt/trust-nobody/repository/deploy/oracle/auto-deploy-ol9.sh --retry
```

Deployment failures are recorded in history as `failed`; the old release is kept or restored
automatically. Rollback never runs `npm ci` and never reverses database migrations. To deploy
an approved release automatically, create a `release-YYYYMMDD-HHMMSS` tag through the Release
workflow (Section 6.2); the timer picks it up within `AUTO_DEPLOY_INTERVAL`.

Configuration rollback: setup backups are stored in `/var/backups/trust-nobody/setup-<UTC>/`
(`trust-nobody.env`, `trust-nobody.service`, `10-limits.conf`, `Caddyfile`,
`trust-nobody-autodeploy.service/.timer`, `trust-nobody-ca.crt`). Restore the needed file, then
run `sudo systemctl daemon-reload && sudo systemctl restart trust-nobody` and
`sudo systemctl reload caddy` as appropriate. Backup files may contain `DATABASE_URL` and
`DEPLOY_TOKEN`; the backup directory is mode 700 and env backups stay mode 600, owned by root.
Do not run `update-ol9.sh` from the old path `/opt/trust-nobody/deploy/oracle/` after migration;
use the `repository/` path shown above.

## 11. Validation report (development machine only)

Performed locally on macOS arm64 with Node.js v22.24.0 / npm 10.9.9 (the previous local
Node.js 20.6.1 cannot load `@fastify/static` 11 because it lacks `require(esm)`; a temporary
Node.js 22.24.0 matching the server was used) and a temporary local PostgreSQL 17 cluster.
Oracle Linux 9 was not available locally.

| Check | Result |
|-------|--------|
| `bash -n` on all `deploy/oracle/*.sh` and `tests/deploy/release-harness.sh` | Pass |
| ShellCheck 0.10.0 `-x` on all deployment scripts, `setup.sh`, and harness | 0 warnings, exit 0 |
| `npx tsc --noEmit` | Pass |
| `npm run test:unit` | 72/72 passed (59 engine, 5 bots, 1 simulation, 7 PostgreSQL TLS option tests) |
| `npm run test:integration` without PostgreSQL | 12 passed, 5 PostgreSQL store tests skipped (expected) |
| `TEST_DATABASE_URL=... npm run test:integration` with local PostgreSQL 17 | 17/17 passed (7 server, 2 CORS, 3 drain, 5 PgStore) |
| `npm run test:e2e` (Playwright Chromium, Node 22) | 6/6 passed in 2.7 min |
| `npm run build` (Vite 6.4.6, Node 22) | Pass (137 modules; bundle `dist/`) |
| Clean `npm ci --omit=dev` in an empty temp dir, Node 22 | Pass; `tsx`, `fastify`, `@fastify/static`, `pg`, `zod`, `socket.io`, `better-sqlite3` present; `vite`, `vitest`, `typescript`, `@playwright/test`, `@vitejs/plugin-react`, `concurrently` absent; native `better-sqlite3` in-memory query works; production imports load |
| `npm audit --omit=dev --audit-level=moderate` | **0 vulnerabilities** (before: 6 = 4 high, 2 moderate, 0 critical) |
| `npm audit --audit-level=moderate` (all) | **0 vulnerabilities** (before: 12 = 3 critical, 4 high, 5 moderate) |
| `bash tests/deploy/release-harness.sh` | 113 checks passed, 0 failed |
| Harness: release switching, retention, failed deployment auto-rollback, failed npm ci, rollback previous/commit, rollback target failure exit 3, both unhealthy exit 4, lock contention, failed-tag blocking and supersede, manual rollback protection, explicit retry, off-branch tag ignored, disabled config, status script, token not leaked | Pass (stubbed npm/curl/systemctl + real local Git) |
| Internal drain endpoint tests (`drain.test.ts`) | 3/3 passed (auth, proxy header rejection, disabled token 404, drain blocks new matches, running match finishes, reconnect, cancel/resume) |
| PostgreSQL TLS option tests (`pgSsl.test.ts`) | 7/7 passed (verify+CA, aliases, missing CA fail, URL parameter stripping, unverified modes, invalid mode); previously also verified against a local self-signed private CA and a live local PostgreSQL 17 connection |
| Production build / dependency install | Pass (see above) |

Not tested in this environment (must be treated as unverified until run on target):

- Running `setup-ol9.sh`, `release-ol9.sh`, `rollback-ol9.sh`, `status-ol9.sh` or
  `auto-deploy-ol9.sh` on an actual Oracle Linux 9.9 host; `systemd-analyze verify` on the
  installed unit/timer; actual systemd limits, timer scheduling and OOM behaviour.
- SELinux enforcing domain/boolean behaviour with the installed Caddy binary; firewalld active
  zone checks; Caddy validation/reload; DNF/NodeSource installation; migration of the real
  legacy checkout (including real uncommitted changes) and `git fetch --unshallow`.
- A real Supabase pooler connection with the downloaded `prod-ca-2021.crt`; only local TLS tests
  and code review confirm the verify path.
- Running the GitHub Actions CI and Release workflows on GitHub (YAML/commands reviewed locally
  only), the `production` environment reviewer gate, tag creation with `GITHUB_TOKEN`, and
  Cloudflare Pages deploy hook coordination.
- Cloudflare Pages production deploy; Ubuntu `setup.sh` execution; Docker image build; live
  DNS/VCN/firewall/HTTPS checks on the server.
- Real multi-human production load on the 945 MiB VM; `ROOM_MAX=50` and the memory/CPU limits
  remain a baseline until measured.

## 12. Known limitations and residual risks

- No Oracle Linux 9 host was available; the deployment scripts have not been executed on OL9.
  Watch the first run, especially unit validation, migration output, journal logs and health.
- No zero-downtime deployment: in-memory rooms are lost on every restart; drain only lets
  matches finish within `DRAIN_TIMEOUT_SECONDS`. See Section 4 for exact unavoidable losses.
- The first migration from the legacy checkout stops the service and has no drain endpoint or
  token in the running process; schedule it during low activity.
- A failed release is blocked by tag/SHA floor logic; a newer approved tag supersedes it, or an
  operator runs `--retry`. Manual rollback protection can be overridden by an explicit retry
  (which may redeploy the rolled-back release) or a newer approved tag.
- Auto-deploy trusts `release-YYYYMMDD-HHMMSS` tags pushed to the repository. Protect tag
  creation and configure required reviewers on the `production` environment; anyone with
  repository write access can otherwise push an eligible tag.
- `checkout` of the repository uses HTTPS; if the repository becomes private, configure a
  read-only deploy key for `opc` or a fine-grained token in `opc`'s git credential helper; no
  such credential is stored by these scripts. GitHub Actions needs `contents: write` for the
  tag job (or a repository workflow permission that allows it).
- Resource limits are a baseline for 945 MiB RAM; combined hard limits can exceed usable RAM
  (deployment is killed first by OOM score). Measure before raising `ROOM_MAX`.
- Existing working Caddy configuration for the domain is kept unchanged; `/api/internal/*`
  may still be proxied to the backend (which rejects public calls with 403) until the operator
  merges the 404 block manually.
- `DATABASE_SSL=auto`/`require` remain unverified legacy modes outside production setup; the
  app logs a warning. Supabase’s CA certificate must be downloaded manually and updated if
  Supabase rotates it.
- Single Node process; Redis and multi-instance rolling deployment are not implemented.
- `docs/TEST_REPORT.md` contains earlier test results from the previous review; the current
  authoritative results are in Section 11 and in CI.

## 13. Requirement completion checklist

| Phase | Requirement | Status |
|-------|-------------|--------|
| A | Investigate all npm audit findings, production vs development, applicability | Done (before: prod 6, all 12; see Section 3) |
| A | Upgrade Fastify, @fastify/static, Zod, Vite, Vitest and affected packages compatibly; resolve breaking API changes | Done; typecheck, unit, integration, E2E and build pass |
| A | Preserve gameplay, API, DB compatibility and frontend; no `npm audit fix --force` | Done; verified by full test suites; `--force` not used |
| A | Zero high/critical production vulnerabilities; document unresolved issues | Done: 0 production and 0 total audit findings; package engine/node requirement documented |
| B | Layout `repository`, `releases/<sha>`, `current`, `previous`, `shared` | Done in setup and common library |
| B | Prepare releases without touching running release; install deps as opc, never root | Done (`git archive`, isolated `.build-*`, `runuser` as `opc`) |
| B | Validate before activation; atomic symlink switch; update systemd to active release | Done (import validation, temp symlink + rename, `WorkingDirectory=.../current`) |
| B | Retain last three successful releases subject to disk; preserve env/certs/data | Done (`KEEP_RELEASES=3`, disk check, env/CA/state outside releases) |
| B | Migrate existing checkout without losing uncommitted changes | Done in setup (rsync `.git` + uncommitted files, legacy backup, shallow unshallow; not run on real OL9) |
| B | Deployment locks; automatic restore on health failure; rollback without dependency reinstall; runtime account cannot modify releases | Done; harness verifies lock, rollback, prepared rollback; permissions/ownership implemented |
| C | `rollback-ol9.sh`: previous, list, specified commit, health checks, logging/exit codes, rollback recovery | Done; harness verifies exit codes 0/3/4, list, previous/commit, no npm install; OL9 not executed |
| C | Commands for active release, history, server health; never reverse DB migrations | Done (`status-ol9.sh`, `--list`, history file/state, explicit no-migration-rollback design) |
| D | CI validates typecheck, unit, integration, build, audits, deployment scripts | Done in `.github/workflows/ci.yml` (not yet run on GitHub) |
| D | Only explicitly approved releases that passed CI deployable; secure promotion | Done in `.github/workflows/release.yml`: branch-tip + successful CI verification, `production` environment approval, re-verify, tag-only push; requires environment reviewer setup |
| D | Lightweight systemd timer/service every 5 minutes, configurable; no repeat failed release until retry/superseded; manual rollback protected; enable/disable | Done in templates, config, `auto-deploy-ol9.sh`; harness verifies selection/blocking/protection/retry; not run under systemd on OL9 |
| D | No SSH to GitHub Actions, no self-hosted runner, no privileged GitHub creds on server | Done (outgoing public `git fetch` only; workflow-scoped `GITHUB_TOKEN` only in GitHub) |
| D | Coordinate Cloudflare Pages releases with backend compatibility | Documented production branch/build config, backward-compatibility rule and optional post-approval Pages deploy hook; no server credentials |
| E | Draining: refuse new matches, allow existing matches to finish within configurable timeout, allow reconnect, cancel, secure internal endpoints | Done in `rooms.ts`/`index.ts`; drain integration tests pass; `DRAIN_TIMEOUT_SECONDS` configurable |
| E | Graceful Socket.IO and DB pool close; document interruptions and in-memory loss; no zero-downtime claim | Done (`close()` sequence; Section 4 documents loss); timeout/interruption documented |
| F | Evaluate systemd limits for 945 MiB/2.5 GiB swap/1 shared OCPU; deployment + app cannot exhaust resources | Limits reviewed and changed (app 384/512/1024/120%, deploy 320/448/1536/100% + OOM priority); caveats and measurement plan documented; not measured on VM |
| F | Preserve SELinux enforcing, firewalld, SSH restrictions, Caddy HTTPS, verified Supabase TLS, loopback binding; review CA instructions; never silently bypass TLS | Preserved and verified statically/in setup; CA instructions reviewed; unverified remote TLS now warns; production setup rejects auto/disable |
| G | Bash syntax, ShellCheck, typecheck, unit, integration, E2E, production build, production dep install, prod/dev audits | Done locally on Node 22; results in Section 11 |
| G | Release switching, failed deployment, auto rollback, concurrent deployment, secret exposure tests | Done via harness (113 checks), drain test (3), setup secret checks statically; real OL9 not tested |
| G | Identify validations that remain untested | Section 11 lists all untested OL9/GitHub/Cloudflare/Supabase live items |
