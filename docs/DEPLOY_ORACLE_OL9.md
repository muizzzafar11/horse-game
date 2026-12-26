# TRUST NOBODY — Oracle Linux 9 Deployment and Security Review

Status date: 2026-12-26. Target: Oracle Cloud Always Free `VM.Standard.E2.1.Micro` (x86_64),
Oracle Linux Server 9.9, 945 MiB RAM, 2.5 GiB swap, about 21 GB free disk, public IP
`40.233.114.138`, hostname `trust-nobody-api.duckdns.org`, user `opc`, app at
`/opt/trust-nobody`, repository `https://github.com/muizzzafar11/trust-nobody`, branch
`trust-nobody`, Supabase PostgreSQL (Session pooler), Cloudflare Pages frontend.

Nothing in this document was executed on the Oracle Linux server. All repository changes were
made and checked on the development machine only. The existing Ubuntu flow (`deploy/oracle/setup.sh`)
is preserved.

## Files

| File | Purpose |
|------|---------|
| `deploy/oracle/setup-ol9.sh` | Idempotent Oracle Linux 9 setup: packages, service accounts, permissions, dependencies, env file, systemd, firewalld, Caddy, health and security checks |
| `deploy/oracle/update-ol9.sh` | Safe update: fetch/pull `trust-nobody`, install dependencies, validate, restart, health check, automatic rollback on failure |
| `deploy/oracle/trust-nobody.service` | Hardened systemd unit shared by Ubuntu and Oracle Linux 9 |
| `deploy/oracle/Caddyfile` | HTTPS reverse proxy template for `127.0.0.1:8787` with WebSocket support (Caddy v2 handles Socket.IO upgrades) |
| `src/server/pgStore.ts` | PostgreSQL adapter with `DATABASE_SSL=verify` + `DATABASE_SSL_CA` for Supabase's private CA |
| `src/server/rooms.ts`, `src/server/index.ts` | Pass `DATABASE_SSL_CA` from the environment to the PostgreSQL store |
| `tests/unit/pgSsl.test.ts` | Unit tests for TLS option building (verify, CA, aliases, invalid modes) |

## What `setup-ol9.sh` does

1. **OS check.** Requires Oracle Linux 9 (`ID=ol`, version 9.x) and `dnf`. Refuses to run on other
   systems unless `TN_FORCE_OS=1`.
2. **Protects existing infrastructure.** Uses `dnf` (never `apt-get`), `firewalld` (never `ufw`),
   and never disables SELinux or firewalld. Existing packages and services are detected and
   skipped when they work (Node.js >= 20, Caddy, git, rsync, curl, firewalld, existing Caddy
   configuration for the same domain).
3. **Collects inputs safely.** Reuses values from an existing `/etc/trust-nobody.env` on rerun.
   Asks for the Supabase DATABASE_URL with hidden input (`read -rs`). It is never passed on a
   command line, printed, or written to Git. The Supabase CA path is not secret.
4. **Accounts and ownership.** Creates the system account `trustnobody` with a nologin shell
   (no home, locked password) if missing, and enforces a nologin shell if it exists. The
   deployment account (`opc`, or the owner of `/opt/trust-nobody`) keeps ownership of the
   source. `trustnobody` gets read/execute permission only (`go-w`); the service runs as
   `trustnobody` and cannot modify the code.
5. **Dependencies.** Runs `npm ci --omit=dev` as the deployment account (never root), with
   `NODE_OPTIONS=--max-old-space-size=512` for the 1 GB host. `tsx` was moved from
   `devDependencies` to `dependencies`, because the production start command is
   `node --import tsx src/server/index.ts`. If `npm ci` fails, the script installs only the
   missing C/C++ build tools (`gcc`, `gcc-c++`, `make`, `python3`) with `dnf` and retries once
   for native `better-sqlite3` compilation. A lockfile stamp skips `npm ci` when nothing changed.
   The client build is **not** run on the VM; Cloudflare Pages builds the website.
6. **Environment file.** Writes `/etc/trust-nobody.env` atomically with `root:root` mode `600`
   and verifies the permissions. Contents: `NODE_ENV=production`, `GAME_HOST=127.0.0.1`,
   `GAME_PORT=8787`, `PUBLIC_URL` (Pages URL), `ALLOWED_ORIGINS` (Pages origin, no wildcard),
   `DATABASE_URL`, `DATABASE_SSL=verify`, `DATABASE_SSL_CA=/etc/trust-nobody-ca.crt` (when
   provided), `ANALYTICS_ENABLED=true`, `ROOM_MAX=50`, `FAST_MATCHES=false`.
7. **Systemd.** Installs the hardened unit and a drop-in with memory/CPU limits, backs up the old
   files, validates with `systemd-analyze verify`, and restores the old files if validation
   fails. Unit hardening: `User/Group=trustnobody`, `NoNewPrivileges`, `ProtectSystem=strict`,
   `ProtectHome`, `PrivateTmp`, `PrivateDevices`, kernel/clock/hostname/control-group protection,
   `ProtectProc=invisible`, `ProcSubset=pid`, empty `CapabilityBoundingSet`, syscall filter
   `@system-service`, `RestrictAddressFamilies`, `RestrictNamespaces`, `RestrictSUIDSGID`,
   `UMask=0077`, `ReadOnlyPaths=/opt/trust-nobody`, `Restart=on-failure`, `TimeoutStopSec=20`
   with `KillSignal=SIGTERM` (the app already shuts down gracefully on SIGTERM).
8. **Resource limits.** The drop-in is sized from `/proc/meminfo`: on this 945 MiB VM,
   `MemoryHigh` ≈ 472 MiB (50%), `MemoryMax` ≈ 661 MiB (70%), `MemorySwapMax=1536M`,
   `CPUQuota=150%`. This leaves about 30% of RAM for the OS, SSH, Caddy and systemd. Limit
   values are logged in the summary. `ROOM_MAX=50` is an untested initial value; keep the limits
   and `ROOM_MAX` under observation and raise them together only after measuring RSS.
9. **Firewall.** Requires `firewalld` running. Adds `http` and `https` services only if missing.
   Removes a permanent `8787/tcp` rule if one exists. Never opens 8787, never edits SSH rules.
   Verifies `http`/`https` allowed and 8787 not allowed.
10. **Caddy.** Installs Caddy from the official COPR repo only if missing. If the existing
    Caddyfile already serves the chosen hostname and proxies to `127.0.0.1:8787`, it is kept
    unchanged after validation (it is **not** overwritten). Otherwise the rendered template is
    validated, the current file is backed up, the new file is validated after install, and
    Caddy is reloaded or started. A reload/start failure restores the previous file. Caddy v2
    proxies HTTPS and WebSocket/Socket.IO traffic automatically with `flush_interval -1` and
    sends HSTS, `nosniff` and referrer headers.
11. **SELinux.** Never disabled. If SELinux is Enforcing and Caddy runs in `httpd_t`, the script
    enables the persistent boolean `httpd_can_network_connect` (the standard policy allowance
    for a web server to connect to `127.0.0.1:8787`). If Caddy runs in `unconfined_service_t`
    (the usual case for the Caddy COPR binary), no SELinux change is needed and none is made.
    The Node service also runs unconfined and only reads `/opt/trust-nobody` (default `usr_t`
    label, readable). The script does not change SELinux policy or labels.
12. **Service start.** Restarts `trust-nobody` only if the env file, unit, drop-in, dependencies
    changed or the service is not active. Waits up to 45 s for `http://127.0.0.1:8787/api/health`.
    On failure it prints `systemctl status` and the last 80 journal lines and exits non-zero.
13. **Verification.** Checks public `https://<domain>/api/health` (up to 40 s), CORS preflight
    for the Pages origin (allowed) and a random origin (rejected), `ss` shows only
    `127.0.0.1:8787`, and `/.env`, `/etc/trust-nobody.env`, `/data/trust-nobody.db`,
    `/trust-nobody.db`, `/.git/config` do not return secret content. It also verifies env/CA
    permissions, service user, source owner and absence of world-writable files.

The script is safe to rerun: unchanged env/systemd/Caddy files are left alone, dependencies are
skipped when the lockfile stamp matches, and the service is not restarted without a change.
Backups are written to `/var/backups/trust-nobody/setup-<UTC timestamp>/` only when a file is
replaced.

## Supabase setup (production PostgreSQL)

1. Create a Supabase project (Free plan) near the Oracle region and save the database password.
2. **Connect → Session pooler** (port `5432`, IPv4-compatible). Use that URI:
   `postgresql://postgres.<project-ref>:<URL-encoded password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
   Do not use `db.<ref>.supabase.co` (IPv6-only for new projects) and do not use port `6543`
   for this Session pooler setup. URL-encode special characters in the password.
3. **Download the database CA certificate:** Supabase Dashboard → Project Settings → Database →
   SSL Configuration → **Download certificate** (`prod-ca-2021.crt`). Supabase's pooler
   certificate (`*.pooler.supabase.com`) is signed by "Supabase Intermediate 2021 CA", a
   private CA that is not in Node's trust store. Verified TLS therefore needs this file.
   Copy it to the server and install it as root:
   ```bash
   sudo install -m 644 -o root -g root prod-ca-2021.crt /etc/trust-nobody-ca.crt
   ```
4. Run `setup-ol9.sh`. It writes `DATABASE_SSL=verify` and
   `DATABASE_SSL_CA=/etc/trust-nobody-ca.crt`, so Node verifies both the certificate chain and
   the hostname (`*.pooler.supabase.com`). `DATABASE_SSL=require` remains available only as an
   explicit encrypted-but-unverified fallback (`sudo TN_DATABASE_SSL=require bash ...`).
5. No schema work is needed: on first start `PgStore` creates the tables, indexes and row level
   security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`), so only the database owner can read
   or write. The browser never receives a Supabase key. A small `SELECT 1` runs every 6 hours to
   keep the Free project active. The app never drops, truncates or alters existing data.
6. Verify from the server after setup (this does not print the password):
   ```bash
   sudo systemctl status trust-nobody --no-pager
   curl -fsS https://trust-nobody-api.duckdns.org/api/health
   sudo journalctl -u trust-nobody -n 50 --no-pager
   curl -fsS 'https://trust-nobody-api.duckdns.org/api/leaderboard?period=all&category=earnings'
   ```
   If the log says the CA or certificate cannot be verified, download the certificate again from
   the same project/region and reinstall it.

TLS behavior in code (`prepareConnection` in `src/server/pgStore.ts`):

| `DATABASE_SSL` | Local host | Remote host |
|----------------|------------|-------------|
| `auto` (default in app; legacy) | no TLS | encrypts only, **no** certificate verification |
| `verify` (or `verify-full`/`verify-ca`) | verified TLS | verified TLS; uses system CAs plus `DATABASE_SSL_CA` if set |
| `require` | encrypts only, unverified | encrypts only, unverified |
| `disable` | no TLS | no TLS |

Any `sslmode`, `sslrootcert`, `sslcert`, `sslkey` or `ssl` query parameter in the URL is stripped
so it cannot silently override the selected mode. An unknown mode or unreadable CA file fails at
startup (fail closed). Production OL9 always writes `verify`.

## Cloudflare Pages setup

1. Cloudflare Dashboard → **Workers & Pages → Create → Pages → Connect to Git**.
2. Repository: `https://github.com/muizzzafar11/trust-nobody`. Branch: `trust-nobody`.
3. Framework preset: **None**. Build command: `npm run build`. Build output directory: `dist`.
4. Production environment variables:
   - `VITE_SERVER_URL=https://trust-nobody-api.duckdns.org` (no trailing slash)
   - `NODE_VERSION=22`
   - optional `PUBLIC_URL=https://your-custom-domain.example` when using a custom domain; if
     omitted, Cloudflare's `CF_PAGES_URL` is used to fill canonical/Open Graph tags,
     `robots.txt`, `sitemap.xml` and `_redirects` (SPA fallback for `/r/CODE` invites).
5. Deploy. Note the resulting Pages URL (for example `https://<project>.pages.dev`).
6. The Oracle backend must allow exactly that origin. On the server, rerun the setup script
   (existing values are offered as defaults) or pass it explicitly:
   ```bash
   sudo TN_PAGES_URL='https://<project>.pages.dev' bash /opt/trust-nobody/deploy/oracle/setup-ol9.sh
   ```
   This updates `PUBLIC_URL` and `ALLOWED_ORIGINS` in `/etc/trust-nobody.env` and restarts the
   service only if the file changed. Never set `ALLOWED_ORIGINS=*` in production.
7. If a custom domain is added in Cloudflare Pages, add `https://<custom-domain>` to
   `ALLOWED_ORIGINS` (comma-separated) and set `PUBLIC_URL` to the main site URL.
8. Submit `https://<site>/sitemap.xml` in Google Search Console and Bing Webmaster Tools after
   the Pages deploy. Use the Pages URL you gave the backend. No ranking is guaranteed.

## First deployment on the Oracle Linux server

After the changes are reviewed, committed and pushed (do not push before review):

```bash
# On the development machine, after review: commit and push the changes to trust-nobody
# (the repo on the server is https://github.com/muizzzafar11/trust-nobody)
git add -A
git commit -m "Harden Oracle Linux 9 deployment for Trust Nobody"
git push origin trust-nobody

# On the Oracle Linux server (as opc)
sudo -u opc git -C /opt/trust-nobody status --short
sudo -u opc git -C /opt/trust-nobody pull --ff-only origin trust-nobody
chmod +x /opt/trust-nobody/deploy/oracle/setup-ol9.sh /opt/trust-nobody/deploy/oracle/update-ol9.sh

# Install the Supabase CA certificate copied from Dashboard -> Database Settings -> SSL Configuration
sudo install -m 644 -o root -g root /tmp/prod-ca-2021.crt /etc/trust-nobody-ca.crt
rm -f /tmp/prod-ca-2021.crt

# Run the idempotent setup. It asks for the Supabase Session pooler URL with hidden input,
# detects trust-nobody-api.duckdns.org from the existing Caddyfile, and asks for the Pages URL.
cd /opt/trust-nobody
sudo bash deploy/oracle/setup-ol9.sh
```

The setup script does not change the SSH service, password settings, RPCBind, kdump, swap,
sysctl settings or installed OS updates. It only adds `http`/`https` to firewalld if missing,
never opens 8787, and leaves the working Caddy configuration for
`trust-nobody-api.duckdns.org` in place when it already proxies to `127.0.0.1:8787`.

Useful checks after setup:

```bash
getenforce                                         # Enforcing
sudo firewall-cmd --list-all                       # ssh, http, https only; no 8787
ss -ltnp | grep 8787                               # 127.0.0.1:8787 only
systemctl status trust-nobody caddy --no-pager
curl -fsS http://127.0.0.1:8787/api/health
curl -fsS https://trust-nobody-api.duckdns.org/api/health
systemctl cat trust-nobody
```

## Updating and rollback

```bash
sudo bash /opt/trust-nobody/deploy/oracle/update-ol9.sh
```

The update script runs as root but performs Git and npm as the deployment account (`opc`). It
requires the checkout to be clean on branch `trust-nobody`, fetches `origin/trust-nobody`,
fast-forwards only (no forced reset on pull), installs dependencies (`npm ci --omit=dev`, or
`--include=dev` for older commits where `tsx` is still a devDependency), validates that
`src/server/index.ts` imports, restarts `trust-nobody`, and checks local health plus public
HTTPS health. The public check can be skipped with `TN_SKIP_PUBLIC_CHECK=1`.

If any step fails (dependency install, code import, restart, local health or HTTPS health), it
resets tracked files to the previous commit, reinstalls that commit's dependencies, restarts the
service and checks health again. It never edits `/etc/trust-nobody.env`, Caddy, systemd unit
files or database data. The update script copies itself to a temporary file before running, so
a changed script pulled from Git cannot interrupt an update in progress.

Manual rollback if needed:

```bash
cd /opt/trust-nobody
sudo -u opc git log --oneline -5
sudo -u opc git reset --hard <previous-commit>
cd /opt/trust-nobody && sudo -u opc env HOME=/home/opc NODE_OPTIONS=--max-old-space-size=512 \
  npm ci --omit=dev --no-audit --no-fund
sudo systemctl restart trust-nobody
curl -fsS http://127.0.0.1:8787/api/health
```

Configuration rollback: setup backups are stored in
`/var/backups/trust-nobody/setup-<timestamp>/` (`trust-nobody.env`, `trust-nobody.service`,
`10-limits.conf`, `Caddyfile`, `trust-nobody-ca.crt`). Restore the needed file, run
`sudo systemctl daemon-reload && sudo systemctl restart trust-nobody`, then
`sudo systemctl reload caddy`. Backups contain the env file with the database URL: the backup
directory is mode 700 and files keep mode 600, owned by root. Remove old backups when no longer
needed.

## Dependency vulnerability review (2026-12-26)

`npm audit --omit=dev` (production dependencies): **6 vulnerabilities — 2 moderate, 4 high,
0 critical**. `npm audit` (including devDependencies): **12 — 5 moderate, 4 high, 3 critical**.
No upgrades were applied because all available fixes are breaking major versions; this change
does not blindly upgrade major dependencies.

| Package | Scope | Severity | Issue summary | Fix available | Status / mitigation |
|---------|-------|----------|---------------|---------------|---------------------|
| `fastify` 4.29.1 | production, direct | high | Multiple advisories: DoS in `sendWebStream`, Content-Type tab validation bypass, `X-Forwarded-*` spoofing from untrusted connections, schema/validation and auth bypass via malformed URLs or async validation, etc. | `fastify@5.12.10` (major) | Not upgraded. Backend is HTTP/1.1 behind Caddy; routes use Zod validation, no Fastify schemas; body limit 32 KB. Plan Fastify 5 upgrade separately. |
| `@fastify/static` 7.0.4 | production, direct | high | Authorization bypass via non-canonical paths; route guard bypass/path traversal | `@fastify/static@11.0.0` (major) | Not upgraded. In the OL9 split setup the server has no `dist/` and serves no static files; single-server/Docker mode still uses it. Plan upgrade with Fastify 5. |
| `find-my-way` (via fastify) | production, transitive | high | HTTP/2 DDoS | via `fastify@5.12.10` (major) | Not upgraded. Backend does not enable HTTP/2 (Caddy proxies HTTP/1.1 to 127.0.0.1:8787). |
| `zod` 3.25.76 | production, direct | high | Memory exhaustion validating oversized constrained collections | `zod@4.6.7` (major) | Not upgraded. Request bodies are limited to 32 KB and socket buffers to 100 KB; schemas are small. Plan Zod 4 upgrade separately. |
| `glob`, `minimatch` (via `@fastify/static`) | production, transitive | moderate | AbortSignal cancellation bypass / ReDoS-style glob amplification | via `@fastify/static@11.0.0` (major) | Not upgraded; same mitigation as `@fastify/static`. |
| `vite` 5.4.21 | dev, direct | critical | Dev-server path traversal, cross-origin script execution, `server.fs.deny` bypass, RCE when dev server is network-exposed | `vite@6.4.6` (major) | Dev/build only; dev server binds `127.0.0.1`. Used in Cloudflare Pages build. Upgrade with Vitest separately. |
| `vitest` 2.1.9 / `tinypool` / `@vitest/mocker` / `vite-node` | dev, direct/transitive | critical/moderate | Path traversal/file read, prototype-pollution gadget, mock code injection | `vitest@4.1.12` (major) | Tests only; not installed in production (`npm ci --omit=dev`). Plan test-tool upgrade. |
| `esbuild` | dev, transitive | moderate | Dev server request exposure | via `vite@6.4.6` (major) | Dev only. |

Also seen during clean install: npm deprecation warnings for `prebuild-install@7.1.3` and
`glob@10.5.0` (transitive via `better-sqlite3`), no runtime impact.

Recommended follow-up in a separate change: upgrade Fastify + `@fastify/static` together, Zod 4,
Vite/Vitest, run the full test suite, then rerun `npm audit` and `npm ci --omit=dev`. Until then,
keep the server bound to `127.0.0.1` behind Caddy, keep CORS restricted to the Pages origin, and
do not expose the Vite dev server.

## Validation report

Performed locally on macOS (Node v20.6.1, npm 10.8.3, PostgreSQL 17.12 temporary clusters):

| Check | Result |
|-------|--------|
| `bash -n deploy/oracle/setup-ol9.sh`, `update-ol9.sh`, `setup.sh` | Pass |
| ShellCheck 0.10.0 `-x -S warning` on all three scripts | 0 warnings (exit 0) |
| `npx tsc --noEmit` | Pass |
| `npm run test:unit` | 72/72 passed (59 engine, 5 bots, 1 simulation, 7 new PostgreSQL TLS tests) |
| `npm run test:integration` without PostgreSQL | 9 passed, 5 PostgreSQL tests skipped (expected) |
| `TEST_DATABASE_URL=... npm run test:integration` with local PostgreSQL 17.12 | 14/14 passed (7 server, 2 CORS, 5 PgStore) |
| `PUBLIC_URL=https://trust-nobody.pages.dev npm run build` | Pass (169 modules, `dist/` built) |
| Clean `npm ci --omit=dev` in an empty temp dir | Pass (217 packages); `tsx`, `fastify`, `pg`, `socket.io`, `better-sqlite3` installed; `vite`, `vitest`, `typescript`, `@playwright/test` absent; `node --import tsx` works |
| PostgreSQL verified TLS with local private CA (self-signed test cert) | `verify` + correct CA connects; wrong CA rejected ("self-signed certificate"); missing CA rejected |
| `pg_store` schema/RLS/transaction tests | Pass against local PostgreSQL 17 |
| `systemd-analyze verify`, Caddy validate, SELinux/firewalld behavior on OL9 | **Not run** — no Oracle Linux 9 systemd/SELinux host available. `caddy validate` logic is in the script and guards install/reload, but was not executed against a real Caddy binary |
| Running `setup-ol9.sh` or `update-ol9.sh` on the real OL9 VM | **Not run** (per instruction: no remote access to production) |
| Real Supabase pooler connection with downloaded CA | **Not run** — no Supabase credentials here. Local self-signed CA test confirms the verify path |
| Cloudflare Pages build/deploy | **Not run** — no Cloudflare account access; `VITE_SERVER_URL` split build logic is unchanged and was verified earlier |
| Playwright E2E suite | Not rerun in this review; server/client behavior was not changed except PostgreSQL TLS options |

Idempotency review (static, from the code): reruns reuse existing env values, skip `npm ci` when
the lockfile stamp matches, skip systemd/Caddy rewrites when content is identical, avoid
restarting when nothing changed, avoid duplicate firewalld services, and do not rewrite Caddy
when an existing same-domain proxy config validates. Each replacement takes a timestamped backup
first. Remaining caveat: rerunning with changed `PUBLIC_URL`/`ALLOWED_ORIGINS` intentionally
rewrites the env file and restarts the service.

## Known limitations

- The Oracle Linux 9 script has not been executed on an Oracle Linux 9.9 machine. The first run
  should be watched, especially `systemd-analyze verify` and `journalctl -u trust-nobody`.
- `ROOM_MAX=50` is an initial untested limit for the 945 MiB VM. The memory drop-in protects the
  OS; if the service restarts under load, check `journalctl -u trust-nobody` and
  `systemctl status trust-nobody` for OOM kills before raising limits.
- Supabase's CA certificate must be downloaded manually from the project dashboard and updated
  when Supabase rotates it. TLS fails closed if the file is wrong or missing.
- The Ubuntu script still uses apt/ufw and writes `DATABASE_SSL=auto` (encrypted, unverified);
  that is kept for compatibility with existing Ubuntu installs. Verified TLS on Ubuntu requires
  setting `DATABASE_SSL=verify` and `DATABASE_SSL_CA` manually.
- `auto` and `require` modes still allow unverified TLS for local/legacy setups. Production OL9
  uses `verify`.
- Dependency vulnerabilities listed above remain until a planned major-version upgrade.
- Single server process with in-memory rooms; Redis is not used.
