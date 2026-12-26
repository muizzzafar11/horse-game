# TRUST NOBODY — Oracle Linux 9 Deployment, Release and Production-Readiness Review

Status date: 2026-12-26. Target: Oracle Cloud Always Free `VM.Standard.E2.1.Micro` (x86_64),
Oracle Linux Server 9.9, 945 MiB RAM, 2.5 GiB swap, one shared AMD OCPU, about 21 GB free
disk, public IP `40.233.114.138`, hostname `trust-nobody-api.duckdns.org`, user `opc`,
application root `/opt/trust-nobody`, repository `https://github.com/muizzzafar11/trust-nobody`,
branch `trust-nobody`, Supabase PostgreSQL (Session pooler), Cloudflare Pages frontend, Caddy
HTTPS reverse proxy, Node.js v22.24.0, npm 10.9.9, Git 2.52.1, Caddy v2.11.9.

Nothing in this document was executed on the Oracle Linux server. The production server was
not accessed. Changes are not committed or pushed. All validation below ran on the development
machine (macOS arm64) with Node.js v22.24.0, a temporary local PostgreSQL 17.12 cluster, real
local Git and stubbed/simulated system commands. Oracle Linux 9.9, systemd, SELinux, firewalld,
Caddy reload, GitHub Actions and Cloudflare Pages remain unverified on the real targets.

## 1. Files

| File | Purpose |
|------|---------|
| `deploy/oracle/common-ol9.sh` | Shared library: fixed production paths, test-only overrides, trusted-script guard, lock, state/history, approved remote tag verification and tag ledger, resource preflight, isolated release build, atomic switch, drain, health checks, rollback on failure, Caddy merge |
| `deploy/oracle/migrate-lib.sh` | Transactional, resumable legacy checkout migration with journal, staging copies, disk-space check and preserved backups |
| `deploy/oracle/setup-ol9.sh` | Idempotent OL9 setup: packages and build tools, Node 22, accounts, migration, first release, root-owned trusted bundle, env/token, hardened units and limits, auto-deploy config/timer, firewalld, Caddy protection merge, SELinux check, health/CORS/internal/secret/ownership checks |
| `deploy/oracle/release-ol9.sh` | Manual release deployment for approved tags/commits/refs; explicit logged `--emergency-override`; same build/drain/switch/health/rollback flow |
| `deploy/oracle/update-ol9.sh` | Compatibility wrapper calling `release-ol9.sh --ref origin/trust-nobody` (same approval policy) |
| `deploy/oracle/rollback-ol9.sh` | Roll back to previous or a prepared commit/tag; list releases/history; health checks, recovery, exit codes |
| `deploy/oracle/status-ol9.sh` | Read-only status: releases, history, auto-deploy config/state/timer, service resources, local/HTTPS health, drain status, emergency override log |
| `deploy/oracle/auto-deploy-ol9.sh` | Pull-based deployment checker run from the trusted bundle; remote tag verification, approved-tag selection, failure blocking, retry, resource deferral |
| `deploy/oracle/trust-nobody.service` | Hardened unit for the app as `trustnobody`; `WorkingDirectory=/opt/trust-nobody/current` |
| `deploy/oracle/trust-nobody-autodeploy.service` | Oneshot root unit executing only `/usr/local/lib/trust-nobody-deploy/auto-deploy-ol9.sh`; own resource limits |
| `deploy/oracle/trust-nobody-autodeploy.timer` | Timer template; interval from `AUTO_DEPLOY_INTERVAL` (default 5 min) |
| `deploy/oracle/Caddyfile` | HTTPS proxy template; blocks `/api/internal` and `/api/internal/*` with 404 |
| `.github/workflows/ci.yml` | Node 22 CI: typecheck, build, unit, integration, E2E, audits, bash syntax, ShellCheck, three deploy harnesses, Docker; actions pinned to commit SHAs |
| `.github/workflows/release.yml` | Manual promotion: fail-closed protection attestation, tip + CI verification, `production` environment approval, annotated tag, backend health wait, approved `production` branch update, optional Pages hook |
| `tests/deploy/release-harness.sh` | Real Git + stubbed npm/curl/systemctl: releases, rollback, lock, approvals, emergency override, tag integrity, resource deferral, trusted guard |
| `tests/deploy/migration-harness.sh` | Temporary directories + simulated failures: migration success, disk exhaustion, failed rsync, failpoints after data copy/copy/promotion/mid-move, resume and backup preservation |
| `tests/deploy/setup-lib-harness.sh` | Caddy merge tests (simple/multi-site/localhost/already-protected/refusals), template/unit/static checks, fixed production paths |
| `src/server/index.ts` | Readiness health endpoint with release SHA, database readiness and draining state |
| `tests/integration/drain.test.ts` | Drain/auth/proxy tests plus health readiness/release/draining test |
| `docs/DEPLOY_ORACLE_OL9.md` | This document |

## 2. Release architecture

### 2.1 Directory layout and ownership

```
/opt/trust-nobody/
  repository/              git checkout owned by opc (never executed as root)
  releases/<commit-sha>/   isolated prepared releases with production dependencies
  current -> releases/<active-sha>      root-owned symlink, switched atomically
  previous -> releases/<previous-sha>   root-owned symlink
  shared/                  deploy-history.log, emergency-overrides.log, legacy backups
/usr/local/lib/trust-nobody-deploy/      root-owned trusted scripts/templates (mode 755/644)
/var/lib/trust-nobody/auto-deploy.state   root-only deployment state
/var/lib/trust-nobody/release-tag-ledger  root-only first-seen tag object/commit ledger
/var/lib/trust-nobody/                    trustnobody home dir (no login), not app data
/var/cache/trust-nobody/npm/              npm cache owned by opc, mode 750
/run/trust-nobody/deploy.lock.d/          atomic mkdir lock in a root-owned directory
/etc/trust-nobody.env                     root:root 600 runtime environment and DEPLOY_TOKEN
/etc/trust-nobody-ca.crt                  Supabase CA certificate, root:root 644
/etc/trust-nobody-autodeploy.conf         root:root 644 auto-deploy and resource settings
/etc/systemd/system/trust-nobody.service, trust-nobody.service.d/10-limits.conf
/etc/systemd/system/trust-nobody-autodeploy.service, trust-nobody-autodeploy.timer
/var/backups/trust-nobody/setup-<UTC>/    backups of replaced Caddy/systemd/env/CA files
```

- `/opt/trust-nobody`, `releases`, `shared`, `state`, the lock directory, trusted scripts and
  symlinks are root-owned. `repository` and release directories are owned by `opc`; release
  modes are `u+rwX,go+rX,go-w` so `trustnobody` can read/execute but not modify.
- Root never runs `npm`. `as_deploy()` uses `runuser -u opc -- env -i` with a minimal
  environment and runs `npm ci`, build tools, git fetches and git reads. Setup installs
  `gcc`, `gcc-c++`, `make`, `python3` once; unattended auto-deploy never calls `dnf`.
- Release archives are extracted from committed trees with `git archive` run as `opc`. The
  archive must contain regular `package.json` and `package-lock.json` files (not symlinks).
  `node_modules/tsx` is required; import validation runs as `opc`.
- Every release is built in `.build-<sha>-<pid>` and renamed into `releases/<sha>` only after
  success. `.build-*` leftovers are removed by the next build under the deployment lock.

### 2.2 Transactional legacy migration (`migrate-lib.sh`)

`setup-ol9.sh` copies its bundle to a stable temporary directory before migration. Migration
then runs under the deployment lock with these rules:

1. **Preflight:** if `repository/.git` is absent and legacy `APP_ROOT/.git` exists, free disk
   space is checked (`du` of `APP_ROOT` + 128 MiB margin) before anything is written. Low space
   stops with a clear message and leaves the checkout untouched.
2. **Journal:** `shared/.migration-journal` records `ts`, `backup_dir=shared/legacy-checkout-<ts>`
   and phase (`copying` → `relocating`). Reruns read it and resume the same backup directory.
3. **Data and `.env` backups:** `data` is copied to `shared/.legacy-data.staging.<pid>`, file
   counts are verified, then renamed atomically to `shared/legacy-data`. `.env` is copied to
   `shared/.legacy.env.staging.<pid>` (mode 600, root-only in production) then renamed to
   `shared/legacy.env`. Existing backups are never deleted or overwritten. Stale staging copies
   from an interrupted attempt are removed safely; originals are untouched.
4. **Repository copy:** `rsync -a` copies `.git`, tracked files and uncommitted/untracked source
   to `.migration-repo.<pid>` (excluding only `node_modules`, `dist`, `test-results`,
   `playwright-report`, `coverage`, `data`, `.env` and the new layout names). The copy is
   validated for `.git/HEAD`, owned by `opc` in production, then promoted with one same-filesystem
   rename to `repository/`. Any failure removes the staging directory; the original is intact.
5. **Original checkout backup:** every original top-level entry (old `.git`, `node_modules`,
   `data`, `.env`, configuration files) is moved into `shared/legacy-checkout-<ts>/` (root-only,
   mode 700). Nothing is deleted. The journal stays in `relocating` until all entries are moved
   and ownership is finalized.
6. **Recovery on rerun:** an interrupted run is safe to repeat with the same setup command:
   - interruption before promotion → stale staging is removed, copy restarts, existing data/env
     backups are kept;
   - interruption after promotion or mid-move → journal identifies the backup directory and the
     move resumes; already moved entries are not moved again;
   - leftovers from an older partial migration without a journal are moved into
     `shared/legacy-checkout-recovered-<ts>/`, never deleted;
   - after success the journal is removed and reruns detect `repository/.git` and only verify.
7. **Shallow clones** are unshallowed as `opc` (warning on failure) so ancestry checks work.
   Uncommitted changes are preserved in `repository/` and reported with `git status`; releases
   are always built from committed SHAs. The old `/var/lib/trust-nobody/deps.sha256` is unused.

### 2.3 Privilege separation (root vs deployment user)

- **Critical fix:** the auto-deploy systemd unit previously executed
  `/opt/trust-nobody/repository/deploy/oracle/auto-deploy-ol9.sh` as root. That path is owned and
  writable by `opc`, so any repository-script modification became root code execution. Setup now
  installs a root-owned trusted bundle at `/usr/local/lib/trust-nobody-deploy/` (scripts,
  common/migration libraries, unit/timer templates, Caddyfile) and the unit executes only
  `/bin/bash /usr/local/lib/trust-nobody-deploy/auto-deploy-ol9.sh`. Operational commands in
  this document use that trusted path.
- `guard_trusted_execution()` refuses to run `release-ol9.sh`, `auto-deploy-ol9.sh`,
  `rollback-ol9.sh` or `update-ol9.sh` as root from the `opc`-writable repository when the
  installed trusted copy differs. Trusted bundle updates happen only by rerunning the reviewed
  `setup-ol9.sh` as root; app release tags do not update deployment tooling.
- Git operations on the repository (fetch, archive, rev-parse, ls-remote, log) run as `opc`
  through `git_repo()`/`as_deploy()`. Root reads immutable commit objects, validates SHA/version
  strings and switches root-owned symlinks. Git remote config is not trusted for authorization:
  tag approval queries the hard-coded URL `https://github.com/muizzzafar11/trust-nobody.git`.
- `as_deploy()` uses `env -i` with only `HOME`, fixed `PATH`, `USER`, `LOGNAME`, locale and npm
  cache variables. Root environment variables (tokens, credentials) do not pass into npm
  lifecycle scripts. npm runs only as `opc`, never as root.
- Production paths/commands ignore `TN_*` overrides; those exist only when `TN_TEST_MODE=1`.
  The deployment lock lives in root-owned `/run/trust-nobody/` and rejects a symlinked lock.

### 2.4 Activation, readiness and rollback on failure

`deploy_release()`:

1. If the target SHA is already active, records state and returns success.
2. Runs the resource preflight (Section 7). Failure returns **75** and changes nothing
   (no failed marker). Manual release exits 75; auto-deploy records `deferred` history and
   retries on the next timer tick.
3. Builds the release; a build failure leaves the running service untouched and records failed
   markers/history.
4. Drains matches up to `DRAIN_TIMEOUT_SECONDS` (Section 4).
5. Switches symlinks atomically: temp symlink → rename; `previous` becomes the old active SHA,
   `current` becomes the new SHA. Root owns both links.
6. Restarts `trust-nobody`. Local and HTTPS `/api/health` must return 200 and, when the body
   contains `release`, it must equal the target SHA (old releases without the field are still
   accepted for rollback compatibility). `current` is re-checked.
7. On failure: prints service/Caddy logs, restores `current` to the old release and `previous` to
   its old value, restarts and re-checks health without reinstalling dependencies, removes the
   failed release directory, records `failed` history and sets failed markers. A first release
   that fails leaves no `current` symlink.
8. On success: history `success`, `LAST_OK_*`, clears failed/blocked/deferred markers, prunes to
   the newest three successful releases while always keeping current and previous.

### 2.5 Locking

`setup`, `release`, `rollback` and `auto-deploy` take `/run/trust-nobody/deploy.lock.d` (atomic
`mkdir`, holder PID inside, stale-PID removal). `rollback --list` and `status` are read-only and
take no lock. External manual `systemctl restart` is not coordinated by this lock.

## 3. Dependency security

Upgrades on Node 22 (compatible set, no `npm audit fix --force`): `fastify 5.12.10`,
`@fastify/static 11.0.0`, `zod 4.6.7`, `vite 6.4.6`, `vitest 4.1.12`,
`@vitejs/plugin-react 4.7.0`; `engines.node >=22.12.0` (`@fastify/static` 11 needs Node 22.12+
`require(esm)`). Zod record calls use `z.record(z.string(), z.unknown())`; Vitest 4
`poolOptions` removed. Before: production audit 6 (4 high, 2 moderate), all 12 (3 critical,
4 high, 5 moderate). After this review: **0 vulnerabilities** for `npm audit --omit=dev` and
for `npm audit` (all). The application/game logic and protocol are unchanged except the
readiness fields on `/api/health` and the existing `server_draining` client message.

## 4. Multiplayer draining and internal endpoints

- `RoomManager.draining` refuses new quick/practice/create/join/start/rematch with
  `server_draining`; existing matches continue; reconnect/auth/chat/actions keep working;
  `POST /api/internal/drain/cancel` resumes.
- Internal endpoints: `POST /api/internal/drain`, `POST /api/internal/drain/cancel`,
  `GET /api/internal/status`. Empty `DEPLOY_TOKEN` → 404; otherwise require exact token
  (`timingSafeEqual`), loopback peer (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) and reject any
  request with `x-forwarded-for`, `x-forwarded-host`, `forwarded` or `x-real-ip`. Wrong/missing
  token → 403. Token lives only in `/etc/trust-nobody.env` (root:root 600), is sent by curl
  through a mode-600 temporary `--config` file, and is never logged or put on a command line.
- Caddy protection is now always enforced by setup: new installs use the template; an existing
  valid same-domain Caddyfile is safely merged (Section 6). Setup verifies token access on
  loopback, anonymous loopback 403, and public `/api/internal`, `/api/internal/`,
  `/api/internal/status`, `/api/internal/drain` return 403/404.
- Graceful shutdown: SIGTERM/SIGINT stops tickers, toasts clients, closes Socket.IO via
  `io.close`, closes Fastify and ends the PostgreSQL pool or SQLite handle. Systemd
  `TimeoutStopSec=20`, `KillMode=mixed`. No zero-downtime claim: in-memory rooms/lobbies/chat/
  queue are always lost on restart. If matches remain at drain timeout or on crash, they are
  abandoned; reconnecting clients return to home. During switch/restart health and new
  connections fail for seconds. The first legacy migration has no drain endpoint/token in the
  old process, so plan a quiet period. Single process only; no Redis.

## 5. Release authorization and CI/CD

### 5.1 CI (`.github/workflows/ci.yml`)

Node 22; actions pinned to immutable commit SHAs (`checkout v4.2.2`, `setup-node v4.4.0`,
`upload-artifact v4.6.2`); `persist-credentials: false` on all CI checkouts; least permission
`contents: read`. Jobs: typecheck, build, unit + 10,000-match simulation, integration, Playwright
E2E, production and dev `npm audit` (with `npm ci --ignore-scripts`), bash syntax + ShellCheck +
all three deploy harnesses, Docker build after tests.

### 5.2 Approved release workflow (`.github/workflows/release.yml`)

Fail-closed promotion:

1. **Operator prerequisite gate:** the `verify` job requires repository variable
   `PRODUCTION_ENVIRONMENT_PROTECTED=true`. If unset/false it fails with instructions. Set it
   only after configuring the `production` environment reviewers, deployment branch restriction
   (`trust-nobody`), and rulesets protecting `trust-nobody`, `production` and `release-*` tags.
2. **Verify:** dispatched from `trust-nobody`; SHA must equal the fetched
   `origin/trust-nobody` tip; requires a completed successful `ci.yml` `push` run for that SHA
   on `trust-nobody` (GitHub API with workflow-scoped token).
3. **Approve:** job in GitHub Environment `production`. Required reviewers must be configured and
   self-review disabled for this to gate approval.
4. **Tag:** only after approval, re-verifies tip + CI (branch movement aborts), creates an
   annotated tag `release-YYYYMMDD-HHMMSS` at that SHA and pushes only that tag with the
   workflow token (no PAT).
5. **Backend health gate:** polls public `/api/health` (default
   `https://trust-nobody-api.duckdns.org`, override with repository variable
   `PRODUCTION_HEALTH_URL`) for up to 15 minutes until `ready == true` and `release == SHA`.
   On timeout the job fails and does not touch the frontend.
6. **Frontend branch:** after backend health, verifies `production` is absent or an ancestor of
   the approved SHA, pushes `SHA:refs/heads/production`, and re-reads `git ls-remote` to confirm
   `production == SHA`. Cloudflare Pages must use **`production`** as its production branch, not
   `trust-nobody`. Normal pushes to `trust-nobody` therefore do not deploy the frontend to
   production.
7. **Cloudflare Pages hook (optional):** only after backend health and branch verification,
   re-checks `origin/production == SHA`, writes the hook URL into a mode-600 temporary curl
   config (never argv/logs), POSTs it and deletes the config. Without the secret, the
   `production` branch push is the Pages production trigger (or deploy manually).

### 5.3 Server-side tag authorization, tag replacement and tag ledger

- Automatic and manual deployments authorize only **annotated** `release-YYYYMMDD-HHMMSS` tags
  read with `git ls-remote --tags` against the **hard-coded** remote URL (as `opc`). Local tags
  or `.git/config` changes in the `opc`-owned repository cannot authorize a release. Lightweight
  tags, malformed names, replaced tags or redirected tags fail closed.
- The root-owned `release-tag-ledger` records the first-seen annotated tag object SHA and peeled
  commit SHA for each release tag. A later different object or commit (force-pushed/rewritten
  tag) fails closed with `TAG_INTEGRITY_FAILED=1`; status shows it. The ledger detects
  replacement after first observation; it cannot detect a rewrite that happened before the
  server ever saw the tag.
- Auto-deploy also requires the tag commit to be on `origin/trust-nobody` (fetched from the
  fixed URL), a descendant of the active commit, and not the active/failed/blocked commit.
  Shallow repositories are refused. Floor logic blocks failed releases and manually rolled-back
  releases until a strictly newer tag supersedes them or an operator uses `--retry`.
- Fixed remote fetch: `git fetch --prune --force --tags <fixed-url> +refs/heads/trust-nobody:refs/remotes/origin/trust-nobody`
  as `opc`. Local tag refs are refreshed only for display/history; authorization always uses the
  remote listing and ledger.

### 5.4 Manual deployment policy and emergency override

`release-ol9.sh` follows the same approval policy as automatic deployment by default:

- `--tag TAG` requires an annotated release tag on the fixed remote whose commit is fetched
  locally.
- `--commit SHA` and `--ref REF` (default `origin/trust-nobody`) are accepted only when the target
  commit has an annotated approved tag **on the fixed remote** and is on `origin/trust-nobody`.
  An untagged branch tip is refused.
- `--emergency-override --reason "..."` is the explicit exception. It requires a non-empty reason
  (5–300 chars, sanitized), is refused with `--tag`, logs `EMERGENCY OVERRIDE` to stderr/journal,
  appends `emergency-override` to `shared/deploy-history.log`, and appends
  UTC/SHA/tag/actor/reason to `shared/emergency-overrides.log`. The override still uses the same
  build, drain, symlink, health and rollback logic. It does not bypass the trusted-script guard.
- `--retry` clears failed/blocked markers only; it does not bypass tag authorization.
- Rollback does not deploy new code: it switches to an already prepared release and never
  reverses database migrations.

### 5.5 GitHub plan limitations and protection requirements

GitHub currently restricts features by plan/repository visibility:

| Feature | Public repository | Private repository |
|---------|-------------------|--------------------|
| Environments, deployment branches, required reviewers on Free | Available | Unavailable on Free |
| Required reviewers / wait timer on Pro/Team | Available (public) | **Not available** (required reviewers need GitHub Enterprise for private) |
| Repository rulesets for branches/tags on Free | Available (public) | Requires GitHub Pro/Team/Enterprise |
| Protected branches on Free | Available (public) | Requires Pro/Team/Enterprise |

Consequences:

- On a **public** repository with Free/Pro/Team, configure the `production` environment with
  required reviewers (and prevent self-review), restrict deployment branches to `trust-nobody`,
  add rulesets protecting `trust-nobody`, `production`, and tag pattern `release-*` (restrict
  creation/force-push/deletion to trusted actors and allow the release workflow to push tags),
  then set `PRODUCTION_ENVIRONMENT_PROTECTED=true`.
- On a **private** repository, required reviewers and tag/branch rulesets are not available on
  Free/Pro/Team. The release workflow fails closed in that state (the variable gate prevents
  silent unprotected runs). Safe options are: make the repository public under the rules above,
  use GitHub Enterprise, or do not use the workflow — deploy only with the logged server-side
  emergency override after manual review.
- Even in the safe configuration, the server's ultimate trust anchor is who can push release tags
  to the repository (the ledger detects later replacement). Keep write access and tag creation
  restricted; GitHub Environment approvals and rulesets are the human approval boundary.

### 5.6 Auto-deploy configuration, enable/disable and deferral

`/etc/trust-nobody-autodeploy.conf` (root:root 644; setup adds missing keys without overwriting):

```
AUTO_DEPLOY_ENABLED=true
AUTO_DEPLOY_INTERVAL=5min
DRAIN_TIMEOUT_SECONDS=180
DEPLOY_MIN_FREE_MB=512
DEPLOY_MIN_AVAILABLE_MB=192
DEPLOY_MIN_SWAP_FREE_MB=96
DEPLOY_MAX_LOAD_PER_CPU=2.0
```

`AUTO_DEPLOY_INTERVAL` accepts `<number>s|min|h|d`; `DRAIN_TIMEOUT_SECONDS` accepts 0–1800.
Invalid values fall back with a warning. Setup renders and validates the timer, stops it while
setup runs, and enables/starts it only when `AUTO_DEPLOY_ENABLED` is true; each timer run checks
the flag.

```bash
# Disable
sudo systemctl disable --now trust-nobody-autodeploy.timer
sudo sed -i 's/^AUTO_DEPLOY_ENABLED=.*/AUTO_DEPLOY_ENABLED=false/' /etc/trust-nobody-autodeploy.conf

# Enable
sudo sed -i 's/^AUTO_DEPLOY_ENABLED=.*/AUTO_DEPLOY_ENABLED=true/' /etc/trust-nobody-autodeploy.conf
sudo systemctl enable --now trust-nobody-autodeploy.timer

# Change interval/drain/resource thresholds, then re-render and validate:
sudo sed -i 's/^AUTO_DEPLOY_INTERVAL=.*/AUTO_DEPLOY_INTERVAL=10min/' /etc/trust-nobody-autodeploy.conf
sudo sed -i 's/^DRAIN_TIMEOUT_SECONDS=.*/DRAIN_TIMEOUT_SECONDS=300/' /etc/trust-nobody-autodeploy.conf
sudo bash /opt/trust-nobody/repository/deploy/oracle/setup-ol9.sh
```

Auto-deploy states: `LAST_CHECK`, `LAST_ATTEMPT_TAG`, `LAST_OK_SHA/TAG`,
`LAST_FAILED_SHA/TAG`, `BLOCKED_SHA/TAG`, `LAST_DEFERRED_TAG/AT`, `TAG_INTEGRITY_FAILED`.
Resource deferral returns exit 0 (timer does not alarm), writes `deferred` history, and retries
next tick. A failed build/health check writes `failed` and blocks the tag.

## 6. Caddy internal endpoint protection

- Template (`deploy/oracle/Caddyfile`): `@internal path /api/internal /api/internal/*` +
  `respond @internal 404` before `reverse_proxy 127.0.0.1:8787 { flush_interval -1 }`.
- **Existing working Caddyfile (same domain, proxies 127.0.0.1:8787, validates):** setup no
  longer keeps it unprotected. If protection is missing, `merge_caddy_internal_protection()`
  (awk, brace-aware) inserts the matcher/responder before the 8787 `reverse_proxy` line of that
  domain's site block, leaving every other directive and site unchanged. The merged file is
  validated **before** backup/install, installed root:root 644, validated **after** install, and
  reloaded. Any validation or reload failure restores the backup. If the site/proxy structure
  cannot be merged safely (missing site, wrong port, inline site block), setup fails closed
  without changing the file and prints what to add.
- Existing custom protection (`handle /api/internal...` or `@name path /api/internal...`) is
  detected and left unchanged.
- Setup verifies public `/api/internal`, `/api/internal/`, `/api/internal/status`,
  `/api/internal/drain` return 403/404 and loopback token calls work. Local harness tests cover
  simple, multi-site/nested, global options, localhost spelling, already-protected detection and
  refusal cases. Real `caddy validate`/reload on OL9 is still unverified here.

## 7. Resource protection (945 MiB RAM, 2.5 GiB swap, 1 shared OCPU)

### 7.1 Systemd limits (updated)

`trust-nobody.service.d/10-limits.conf`:

| Setting | Value | Reason |
|---------|-------|--------|
| `MemoryHigh` | `320M` | Soft throttle for the app |
| `MemoryMax` | `448M` | Hard app limit; above typical 100–200 MiB idle footprint with room for rooms |
| `MemorySwapMax` | `768M` | Bounded spill instead of OOM kill |
| `CPUQuota` | `120%` | Game keeps CPU priority over the Nice 10 deployment job |
| `OOMScoreAdjust` | `-200` | Prefer to kill deployment work, not the game |

`trust-nobody-autodeploy.service`:

| Setting | Value | Reason |
|---------|-------|--------|
| `MemoryHigh` | `256M` | Soft throttle for npm/git/curl |
| `MemoryMax` | `384M` | Hard deployment limit; app 448M + deploy 384M = 832M, below 945 MiB usable RAM (with swap bounds and OOM preference) |
| `MemorySwapMax` | `1280M` | Allows dependency install to swap instead of touching the game |
| `CPUQuota` | `80%` | Leaves CPU for live gameplay |
| `Nice=10`, `IOSchedulingClass=idle` | — | Low CPU/IO priority |
| `TasksMax=192` | — | Bounded task count |
| `OOMScoreAdjust=300` | — | Killed before the app under memory exhaustion |
| `NODE_OPTIONS=--max-old-space-size=256` (import validation 192 MiB) | — | Bounded Node heap during npm/import |

Filesystem cache, Caddy (~20–40 MiB) and the OS add roughly 150–250 MiB typical usage. The
832M combined cgroup hard cap plus bounded swap avoids deliberate overcommit; real behavior
still depends on live traffic and must be measured.

### 7.2 Pre-deployment resource preflight

Before every build/activation (`deploy_release`), under the lock:

- **Disk:** `DEPLOY_MIN_FREE_MB` (default 512) on the releases filesystem; prunes old releases
  first; still low → defer.
- **Memory:** `MemAvailable` from `/proc/meminfo` ≥ `DEPLOY_MIN_AVAILABLE_MB` (default 192).
- **Swap:** if swap exists, `SwapFree` ≥ `DEPLOY_MIN_SWAP_FREE_MB` (default 96) to avoid
  pushing the guest into heavy swapping.
- **CPU:** 1-minute load average divided by `nproc` ≤ `DEPLOY_MAX_LOAD_PER_CPU` (default 2.0).

If any check fails, the deployment is **deferred** before `npm ci`: manual exit 75 with no
changes; auto-deploy records `deferred` in history/state and returns 0 so the next timer tick
retries. No failed marker is set. Manual rollback is not resource-gated (recovery must proceed).
These thresholds and the systemd limits are configurable reasoned baselines, **not measured on
the Oracle VM**. A real production load test (multiple humans, `ROOM_MAX=50`, observe
`systemctl show trust-nobody -p MemoryCurrent -p MemoryPeak -p MemorySwapCurrent`,
`journalctl -k | grep -i oom`, `/proc/pressure/*`) is still required before raising limits or
`ROOM_MAX`.

## 8. Frontend/backend coordination and rollback compatibility

Cloudflare Pages settings: Git repository `https://github.com/muizzzafar11/trust-nobody`,
**production branch `production`** (not `trust-nobody`), framework preset None, build command
`npm run build`, output `dist`, `NODE_VERSION=22`, `VITE_SERVER_URL=https://trust-nobody-api.duckdns.org`.
Protect `production` with a ruleset so only the release workflow/approved maintainers can push
(where the plan supports it). Preview deployments on PRs/non-production branches stay on preview
URLs; do not add preview origins to `ALLOWED_ORIGINS=*` (setup rejects `*`).

Release order: merge to `trust-nobody` → CI passes → run Release workflow → approve `production`
→ tag pushed → server timer deploys backend → workflow polls `/api/health` until
`release == approved SHA` and `ready == true` → workflow fast-forwards `production` to the
approved SHA and verifies → optional Pages hook / Pages Git build of `production`. An unapproved
push to `trust-nobody` cannot trigger a production frontend build because Pages watches
`production`. If backend health never verifies, the frontend is not published. If the plan cannot
protect `production`, anyone with write access could still push it manually; that residual risk
is documented in Section 12.

Compatibility rules:

- Backend API changes must be backward compatible for at least one backend release: add fields
  and routes before the frontend depends on them; keep existing fields/events/response shapes;
  do not remove/rename routes or Socket.IO events in the same release that adds their
  replacement. The frontend now publishes only after the matching backend is healthy, but a
  manual backend rollback can leave the frontend one release ahead.
- Frontend/backend rollback compatibility: backend rollback (`rollback-ol9.sh`) switches to an
  older prepared release against the current database and never reverses migrations. Keep schema
  changes additive/backward compatible for at least one release. The frontend rollback procedure
  is to fast-forward/repoint `production` to the older approved commit only if its backend
  contract is compatible; Cloudflare Pages can then rebuild. Do not roll back the backend below
  the contract required by the currently deployed frontend. No Cloudflare credentials are stored
  on the Oracle server.

## 9. Supabase TLS verification and CA rotation

Production setup accepts only `DATABASE_SSL=verify` (default) or explicit `require`; `auto` and
`disable` are rejected. `verify` sets `rejectUnauthorized: true` and uses Node's system CAs plus
`DATABASE_SSL_CA` (`/etc/trust-nobody-ca.crt`, root:root 644). URL `sslmode`, `sslrootcert`,
`sslcert`, `sslkey`, `ssl` parameters are stripped so they cannot override the mode. A missing or
unreadable CA fails at startup. `require`/`auto` remote connections log a runtime warning so
unverified TLS is never silent. Supabase Session pooler host (`*.pooler.supabase.com:5432`) and
the downloaded `prod-ca-2021.crt` are required in `verify` mode.

Certificate rotation procedure (manual, documented):

1. Watch Supabase announcements/dashboard; before expiry, download the new CA certificate from
   Supabase Dashboard → Project Settings → Database → SSL Configuration.
2. Verify it is a PEM certificate and inspect dates/subject:
   `openssl x509 -in prod-ca-2021.crt -noout -subject -issuer -dates`.
3. Copy it to the server (root-owned temp path, not world-readable), then install atomically:
   `sudo install -m 644 -o root -g root /path/prod-ca-new.crt /etc/trust-nobody-ca.crt.new`
   `sudo mv /etc/trust-nobody-ca.crt.new /etc/trust-nobody-ca.crt`
   Setup backups of the old file remain under `/var/backups/trust-nobody/setup-*/trust-nobody-ca.crt`.
4. Validate TLS before restart (does not print the password):
   `openssl s_client -connect <pooler-host>:5432 -servername <pooler-host> -CAfile /etc/trust-nobody-ca.crt -verify_return_error </dev/null`
   then `sudo systemctl restart trust-nobody` and check `/api/health` has `ready:true,
   database:"ok"` and logs have no TLS warning. The app reads the CA at startup, so a restart is
   required. If the new CA does not trust the server, restore the old file and do not bypass
   verification.

## 10. Operations and troubleshooting

```bash
# Status / history / state / logs
sudo bash /usr/local/lib/trust-nobody-deploy/status-ol9.sh
sudo bash /usr/local/lib/trust-nobody-deploy/rollback-ol9.sh --list
sudo cat /opt/trust-nobody/shared/deploy-history.log
sudo cat /opt/trust-nobody/shared/emergency-overrides.log      # if any overrides exist
sudo cat /var/lib/trust-nobody/auto-deploy.state
sudo cat /var/lib/trust-nobody/release-tag-ledger
sudo journalctl -u trust-nobody -n 80 --no-pager
sudo journalctl -u trust-nobody-autodeploy -n 80 --no-pager
sudo journalctl -u caddy -n 50 --no-pager

# Deploy an approved release manually
sudo bash /usr/local/lib/trust-nobody-deploy/release-ol9.sh --tag release-YYYYMMDD-HHMMSS
sudo bash /usr/local/lib/trust-nobody-deploy/release-ol9.sh --ref origin/trust-nobody --retry
# Emergency (logged; reason required)
sudo bash /usr/local/lib/trust-nobody-deploy/release-ol9.sh --commit <sha> \
  --emergency-override --reason "why this cannot wait for the approved tag"

# Rollback (no npm install, no DB migration reversal)
sudo bash /usr/local/lib/trust-nobody-deploy/rollback-ol9.sh --to-previous
sudo bash /usr/local/lib/trust-nobody-deploy/rollback-ol9.sh --to-commit <sha-or-tag>
# Exit codes: 0 ok, 2 invalid target, 3 rollback failed but original restored/healthy,
# 4 rollback failed and original not healthy (manual recovery).

# Explicit retry of a failed/blocked/deferred approved tag
sudo bash /usr/local/lib/trust-nobody-deploy/auto-deploy-ol9.sh --retry
```

Configuration rollback: backups in `/var/backups/trust-nobody/setup-<UTC>/` hold
`trust-nobody.env`, units, `10-limits.conf`, `Caddyfile`, auto-deploy units and CA. Restore the
needed file then `sudo systemctl daemon-reload && sudo systemctl restart trust-nobody` /
`sudo systemctl reload caddy`. Backups may contain secrets; the directory is mode 700 and env
backups mode 600 root-owned. Deployment tooling changes in a new commit require rerunning
`setup-ol9.sh` to refresh the root-owned trusted bundle; running the repo copy as root is
refused when it differs.

## 11. Initial deployment commands (prerequisites and order)

The assistant did not commit or push. First, on the development machine, commit and push the
reviewed changes yourself:

```bash
git add deploy/oracle .github/workflows src/server/index.ts tests/deploy tests/integration/drain.test.ts docs/DEPLOY_ORACLE_OL9.md README.md
git commit -m "Harden OL9 migration, privilege separation, release authorization, Caddy, resources and Pages coordination"
git push origin trust-nobody
```

Wait for the **CI** workflow run on `trust-nobody` to pass. Then do the prerequisites in this
order before running setup:

1. **Supabase:** confirm the Session pooler URL (port 5432) and download `prod-ca-2021.crt`.
2. **GitHub protections:**
   - Settings → Environments → `production`: required reviewers (and prevent self-review if
     available), deployment branches restricted to `trust-nobody`.
   - Rulesets: protect `trust-nobody` and `production` branches; protect tags matching
     `release-*` (limit creation/force-push/deletion). Allow the release workflow token to push
     tags/branch where required.
   - Settings → Secrets and variables → Actions → Variables: set
     `PRODUCTION_ENVIRONMENT_PROTECTED=true` only after the above is in place.
     Optional: `PRODUCTION_HEALTH_URL`.
   - Optional: secret `CLOUDFLARE_PAGES_DEPLOY_HOOK` if you want the release workflow to trigger
     Pages after backend health.
3. **Cloudflare Pages:** set production branch to **`production`**, build command
   `npm run build`, output `dist`, `NODE_VERSION=22`, `VITE_SERVER_URL=https://trust-nobody-api.duckdns.org`.
   Protect `production` as above. Ensure production auto-deploys only from `production`.
4. **Server pre-checks (as `opc`, then root where shown):**

```bash
ssh opc@40.233.114.138
# Update the legacy checkout to the reviewed commit (never reset local changes)
sudo -u opc git -C /opt/trust-nobody status --short
sudo -u opc git -C /opt/trust-nobody fetch origin trust-nobody
sudo -u opc git -C /opt/trust-nobody pull --ff-only origin trust-nobody
# If pull refuses because of local changes: review them. Setup preserves them, but the new
# setup scripts must be present first. Commit/stash or copy the reviewed scripts carefully.
# Install/verify the Supabase CA if it is not already present:
sudo install -m 644 -o root -g root /path/to/prod-ca-2021.crt /etc/trust-nobody-ca.crt
# Check host state (quiet period recommended; first migration stops the old service)
free -m; df -h /opt /var; getenforce; sudo firewall-cmd --state
systemctl status trust-nobody caddy --no-pager
```

5. **Run setup from the legacy checkout (safe to rerun if interrupted):**

```bash
cd /opt/trust-nobody
sudo bash deploy/oracle/setup-ol9.sh
```

Prompts reuse existing `/etc/trust-nobody.env` values when present (database URL hidden input
only if missing). Setup: installs tools/build tools/Node 22 if needed, creates `trustnobody`,
migrates the checkout transactionally (original backup under `shared/legacy-checkout-<ts>/`,
data in `shared/legacy-data`, env in `shared/legacy.env`), generates `DEPLOY_TOKEN`, builds the
first isolated release, writes root-owned trusted scripts to
`/usr/local/lib/trust-nobody-deploy/`, installs hardened units/limits/timer/config, verifies
firewalld, merges `/api/internal` protection into the existing valid same-domain Caddyfile
(backup/validate/reload/restore), and checks health, readiness release SHA, CORS, loopback bind,
internal endpoint blocking, secrets, ownership and trusted permissions.

6. **Verify after setup:**

```bash
sudo bash /usr/local/lib/trust-nobody-deploy/status-ol9.sh
sudo bash /usr/local/lib/trust-nobody-deploy/rollback-ol9.sh --list
systemctl status trust-nobody trust-nobody-autodeploy.timer --no-pager
systemctl cat trust-nobody trust-nobody-autodeploy
systemctl show trust-nobody -p User -p MemoryMax -p MemoryHigh -p MemorySwapMax
getenforce
sudo firewall-cmd --list-all
ss -ltnp | grep 8787
curl -fsS http://127.0.0.1:8787/api/health
curl -fsS https://trust-nobody-api.duckdns.org/api/health
curl -sS -o /dev/null -w '%{http_code}\n' https://trust-nobody-api.duckdns.org/api/internal/status   # expect 404
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo ls -l /usr/local/lib/trust-nobody-deploy /opt/trust-nobody/shared
sudo systemctl list-timers trust-nobody-autodeploy.timer --no-pager
```

Expect `/api/health` to include `"ready":true`, `"database":"ok"`, `"release":"<40-hex>"`,
`"draining":false`. Check `trustnobody` is the service user, `opc` owns `repository` and
releases, root owns `/opt/trust-nobody`, trusted scripts, env (600), state and symlinks.
`ExecStart` of auto-deploy must be `/bin/bash /usr/local/lib/trust-nobody-deploy/auto-deploy-ol9.sh`.

7. **First approved release (end-to-end):** GitHub → Actions → Release → Run workflow on
`trust-nobody`. The verify step requires the protection variable; approve the `production`
environment job. After approval, the tag is created, the server timer deploys it within about
5 minutes (watch `journalctl -u trust-nobody-autodeploy -f`), the workflow waits until public
health reports the exact approved SHA, then updates `production` and optionally calls Pages.
Confirm:

```bash
curl -fsS https://trust-nobody-api.duckdns.org/api/health | jq '{ready,release,database,draining}'
sudo cat /opt/trust-nobody/shared/deploy-history.log
git ls-remote https://github.com/muizzzafar11/trust-nobody.git refs/heads/production
```

8. **Rollback drill (quiet period, recommended):** deploy a second approved release if needed,
then test `rollback-ol9.sh --to-previous`, verify health/release, and roll forward with
`release-ol9.sh --tag <newer approved tag> --retry` or a newer tag. Rollback sets blocked markers
so auto-deploy will not immediately undo it.

## 12. Validation results (development machine only)

Environment: macOS arm64, Node.js v22.24.0, npm 10.9.9, ShellCheck 0.10.0, local PostgreSQL
17.12 temporary cluster, real local Git. **Not an Oracle Linux 9 host.**

| Check | Result |
|-------|--------|
| `bash -n` all `deploy/oracle/*.sh` and `tests/deploy/*.sh` | Pass |
| ShellCheck 0.10.0 `-x` all deploy scripts, `setup.sh`, three harnesses | 0 findings, exit 0 |
| `npx tsc --noEmit` | Pass |
| `npm run test:unit` | 72/72 passed (59 engine, 5 bots, 1 simulation, 7 PostgreSQL TLS option) |
| `npm run test:integration` without PostgreSQL | 13 passed, 5 PostgreSQL store tests skipped |
| `TEST_DATABASE_URL=... npm run test:integration` with local PostgreSQL 17.12 | **18/18 passed** (2 CORS, 5 PgStore, 4 drain incl. new health readiness test, 7 server) |
| `npm run test:e2e` (Playwright Chromium, Node 22) | 6/6 passed in 3.0 min |
| `npm run build` (Vite 6.4.6) | Pass (137 modules) |
| `npm audit --omit=dev --audit-level=moderate` | **0 vulnerabilities** |
| `npm audit --audit-level=moderate` (all) | **0 vulnerabilities** |
| Clean production install (`npm ci --omit=dev --ignore-scripts` in temp dir) | Pass (188 packages, fastify present) |
| `bash tests/deploy/release-harness.sh` | **149 passed, 0 failed** (includes nested migration/setup checks) |
| `bash tests/deploy/migration-harness.sh` | **95 passed, 0 failed** |
| `bash tests/deploy/setup-lib-harness.sh` | **46 passed, 0 failed** |
| GitHub workflow YAML parse (Ruby YAML) | Pass (not executed on GitHub) |

Harness coverage proving the fixes:

- **Migration (95 checks):** successful migration preserves `.git`, uncommitted modification,
  untracked file, data, `.env`, node_modules/dist in backup; idempotent rerun creates no second
  backup; low disk refuses before touching anything; failing rsync stub keeps original; failpoint
  after data copy leaves incomplete staging (not published) and rerun cleans it; after copy,
  after promote and mid-move interruptions all resume on rerun with one backup, journal removed,
  uncommitted source intact; existing `shared/legacy-data`/`legacy.env` are never deleted or
  overwritten. These are **simulated filesystem/process failures with real rsync/Git**, not
  OL9/SELinux/ownership tests.
- **Release/rollback/authorization (149 checks):** isolated builds as deploy user, atomic switch,
  drain, health/release mismatch handling, retention, auto-rollback without npm, failed-tag
  blocking, supersede, rollback protection/exit codes 0/3/4, lock contention, off-branch tag
  ignored, disabled config, status, token not leaked; **manual untagged deploy refused**, forged
  local annotated tag refused, emergency override reason required/logged in history and
  emergency log; resource pressure returns 75 without npm/failed marker for memory and CPU,
  succeeds when clear; lightweight tag fails closed and clears after removal; replaced remote tag
  fails closed via ledger; trusted-script guard refuses differing repo copy. Root npm/curl/
  systemctl are stubs; **systemd behavior is not real**.
- **Setup library (46 checks):** Caddy merge for simple/multi-site/global-options/localhost;
  already-protected detection; fail-closed refusals (no site, wrong port, inline site);
  template/unit/static checks (trusted ExecStart, no repository path in unit, no `dnf install` in
  common, resource defaults, app MemoryMax); production paths ignore `TN_*` overrides.
- **Application:** unit 72, integration 18 with PostgreSQL 17, E2E 6, typecheck, production build,
  audits 0. New health test checks `ready`, `database:"ok"`, `draining`, `release` shape and
  `cache-control: no-store`.

Not tested here (must be treated as unverified until run on target):

- Actual Oracle Linux 9.9 execution of `setup-ol9.sh`, release/rollback/auto-deploy under
  systemd, timer scheduling, `systemd-analyze verify`, cgroup limits/OOM behavior, SELinux
  domains/booleans, firewalld active zone, DNF/NodeSource/COPR installs, real legacy migration
  ownership/`git fetch --unshallow`, real `caddy validate`/reload and Caddy merge on the live file.
- Real GitHub Actions execution, environment reviewer gate, rulesets/tag protection behavior,
  `PRODUCTION_ENVIRONMENT_PROTECTED` variable handling, `GITHUB_TOKEN` tag/branch push, and
  Cloudflare Pages production-branch build/hook behavior.
- Live Supabase Session pooler connection with `prod-ca-2021.crt` and real certificate rotation
  (`openssl s_client` command); only local TLS option tests and TLS design review.
- Docker image build (no Docker daemon on this machine); real multi-human load on the 945 MiB
  VM; `ROOM_MAX=50`/limits baseline; actual `caddy` binary is not installed locally.

## 13. Findings by severity

### Critical

1. **Root code execution from deployment-user-writable scripts (fixed).** Auto-deploy unit ran
   `/opt/trust-nobody/repository/deploy/oracle/auto-deploy-ol9.sh` as root; `opc` owns and can
   edit that file. Setup now installs a root-owned trusted bundle under
   `/usr/local/lib/trust-nobody-deploy`, the unit executes that copy, and root refuses differing
   repo copies. Git reads/archive and npm run as `opc` with a minimal environment; build tools
   are installed only by trusted setup, never by unattended auto-deploy. Lock moved to
   root-owned `/run/trust-nobody`, symlink lock refused, production ignores `TN_*` path
   overrides, package manifests must be regular files.

### High

2. **Legacy migration was not transactional or recoverable (fixed).** It deleted an existing
   `shared/legacy-data` before copying, had no disk precheck/journal, and an interruption after
   promotion left originals beside the new repository while reruns reported success. Now uses
   atomic staged copies/renames, journal phases (`copying`/`relocating`), resume on rerun,
   leftover recovery, preserved backups, and failpoints tested.
3. **Manual deployments bypassed approval (fixed).** `release-ol9.sh` deployed any branch
   tip/commit by default. Manual now requires an annotated approved `release-*` tag on the fixed
   remote and commit on the branch; `--emergency-override --reason` is explicit, logged in
   history and `shared/emergency-overrides.log`; `--retry` does not bypass tags.
4. **Release authorization trusted local tags in `opc`-writable repo and did not detect tag
   replacement (fixed).** Authorization now queries the hard-coded GitHub remote URL with
   `git ls-remote` as `opc`, accepts only annotated tags, and records tag object/commit in a
   root-owned ledger; replacement/redirect or lightweight tags fail closed. Local forged tags
   and a changed remote URL cannot authorize. Residual: first-use rewrite before observation and
   GitHub tag-push trust remain (Section 14).
5. **Existing Caddyfile could keep proxying `/api/internal/*` (fixed).** Setup now safely merges
   the exact + wildcard 404 matcher into the existing valid same-domain site block, validates
   before and after install, backs up, reloads and restores on failure; cannot merge → fail
   closed. Template covers both `/api/internal` and `/api/internal/*`; setup checks all public
   internal paths.
6. **No pre-deployment pressure checks; hard limits summed above RAM (fixed).** Limits changed
   to app 448M/320M/768M swap and deploy 384M/256M/1280M swap/80% CPU (sum 832M); preflight
   checks disk, `MemAvailable`, swap free and load per CPU, defers without failed markers (75
   manual, deferred history + retry auto). Thresholds configurable; load testing still required.
7. **Cloudflare Pages deployed branch tip immediately after tag, not after backend health, and
   every push to `trust-nobody` could auto-build production (fixed).** Workflow now waits for
   public `/api/health` `ready && release==SHA`, then fast-forwards the protected `production`
   branch to the exact approved SHA and verifies it before the optional hook (URL kept out of
   argv via mode-600 curl config). Pages production branch must be `production`; provisioning is
   documented; plan without branch protection has residual risk.

### Medium

8. **GitHub plan limitations could make environment approval silently ineffective (mitigated and
   documented).** Added fail-closed repository variable `PRODUCTION_ENVIRONMENT_PROTECTED=true`
   gate and explicit plan table (private Free/Pro/Team lack required reviewers and rulesets).
   Without protections the workflow refuses; use public repo with protections, Enterprise, or
   logged server-side emergency override. Workflow execution on GitHub remains unverified.
9. **Mutable GitHub Action tags / credential persistence (fixed).** Pinned `checkout`,
   `setup-node`, `upload-artifact` to full SHAs; `persist-credentials: false` on CI/verify
   checkouts; least permissions (`contents: write` + `actions: read` only in tag job); hook URL
   not in command arguments/logs.
10. **Root Git/build activity in `opc` repo; inherited environment (fixed).** Git operations run
    as `opc` (`git_repo`), npm via `runuser … env -i`, no dnf in auto-deploy, release dirs
    root-owned, symlink-safe stable updates, health checks verify release SHA.
11. **Health endpoint lacked readiness/version (fixed).** `/api/health` now returns `ok`, `ready`,
    `database` (`ok`/`unavailable` with 503), `release` SHA, `draining`, uptime; DB ping has a
    2.5 s timeout; deployment checks the release SHA; workflow gates Pages on it.
12. **Lock in world-accessible `/run/lock` (fixed).** Root-owned `/run/trust-nobody` lock
    directory with symlink refusal; test overrides only under `TN_TEST_MODE=1`.
13. **Supabase CA rotation undocumented; hook URL in argv (fixed/documented).** Added rotation
    procedure (`openssl x509`/`s_client`, atomic install, restart, restore on failure); hook URL
    moved to curl config file; internal token already used temp config.

### Low

14. **Test and doc gaps (fixed).** Added migration/setup harnesses and new release tests; updated
    this document, README commands (trusted paths, production branch, approval policy).

### Remaining limitations / residual risks

- No Oracle Linux 9 host or Docker daemon was available locally; all systemd/SELinux/firewalld/
  Caddy reload/DNF/real migration/ownership/OOM/timer behavior is still unverified on target.
- GitHub workflows were only YAML-parsed, not run. The plan-limitation gate depends on an
  operator-set variable and correctly configured environment/rulesets; without them any user
  with repo write/tag permission is the trust boundary. The tag ledger detects replacement after
  first observation only. Server fetch uses a fixed HTTPS URL; private repos need a read-only
  credential configured for `opc`.
- Cloudflare Pages production branch `production` must be protected to prevent manual pushes;
  the deploy hook still builds the production branch tip, so a race exists if an unprotected
  branch moves between verification and build (mitigated by re-checking `ls-remote` right before
  the hook). No Cloudflare credentials are stored on the server.
- Emergency override is deliberately available to root and logged; a compromised root can use
  it, and log tampering by root is not prevented.
- Resource limits/thresholds are reasoned baselines, not measured on the 945 MiB VM. Deferral
  can delay a deployment indefinitely under sustained pressure; production load testing and
  monitoring remain necessary. Rollback is not resource-gated by design.
- No zero-downtime deployment; in-memory rooms/matches lost on restart as documented. Single
  process only.
- Deployment tooling does not auto-update via app release tags; rerun reviewed `setup-ol9.sh` to
  refresh the trusted bundle.
- Supabase CA rotation is a manual runbook step; no automated expiry monitor is added.
- Caddy merge tested structurally with fixtures; real `caddy validate`/reload and SELinux context
  on OL9 must be confirmed on the server.
- `docs/screenshots/` remains untracked generated QA output (not part of this change).

## 14. Production-readiness checklist

- [ ] Reviewed changes committed and pushed by the user; CI workflow passes on `trust-nobody`.
- [ ] GitHub `production` environment configured (required reviewers, prevent self-review if
      available, deployment branches `trust-nobody`); rulesets protect `trust-nobody`,
      `production`, and `release-*` tags; variable `PRODUCTION_ENVIRONMENT_PROTECTED=true`.
- [ ] Cloudflare Pages configured with production branch `production`, build `npm run build`,
      output `dist`, `NODE_VERSION=22`, `VITE_SERVER_URL`; `production` branch protected;
      optional deploy hook secret stored only in GitHub.
- [ ] Supabase Session pooler URL ready; `prod-ca-2021.crt` downloaded, valid, installed at
      `/etc/trust-nobody-ca.crt` (root 644); no secrets in git/chat/argv.
- [ ] Server: enough free disk/memory, firewalld active, SELinux enforcing, old checkout updated
      or changes understood, quiet period chosen (first migration stops the old service).
- [ ] `setup-ol9.sh` completed; migration backup and `shared/legacy-data`/`legacy.env` present;
      trusted bundle root-owned; units, timer, limits, env, Caddy merged and validated; public
      and local health OK with `ready:true` and release SHA.
- [ ] Security checks confirmed on target: `getenforce`, `firewall-cmd --list-all`, port 8787
      only loopback, public `/api/internal*` returns 404, anonymous loopback internal call 403,
      token loopback works, env/CA/state/backups permissions, `opc` cannot execute repo scripts
      as root via timer.
- [ ] First Release workflow run approved and deployed; `/api/health` release equals approved
      SHA; `production` branch equals SHA; Pages production deployment matches; auto-deploy logs
      and history clean.
- [ ] Rollback drill done in a quiet period; exit codes/logs understood; rollback blocks
      auto-redeploy of the rolled-back tag until a newer tag/retry.
- [ ] Real production load test completed; observe memory/swap/OOM/PSI; tune `ROOM_MAX`,
      systemd limits and preflight thresholds; confirm CPU/disk/swap headroom.
- [ ] CA expiry/rotation reminder scheduled; backups reviewed and legacy secrets cleaned up only
      after confirming nothing is needed.
