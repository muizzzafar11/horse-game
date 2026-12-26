# TRUST NOBODY

A multiplayer browser social-deduction party game. Ten players, bots and spectators share a
fictional **$1,000,000** prize pool for ten rounds of greed, alliance and betrayal.
No real money, no purchases, no real-money gambling.

- Play: Quick Play (public, ranked with 5 or more humans), Private room with a 6-character code
  and invite link, Practice against 9 bots, or watch as a spectator.
- Rounds: Greed, Betrayal, Democracy (x3), The Traitor, The Sacrifice, The Auction (Immunity /
  Spy / Double Vote), Final Judgment and The Ultimate Betrayal.
- Secret objectives: every player gets one hidden objective (Loyalist, Manipulator, Billionaire,
  Protector, Double Agent). Completed objectives pay a bonus from the house, not from the prize
  pool. Objectives stay hidden until the results screen.
- Extras: 16 original SVG characters, bots with 10 personas, chat (public, pair and spectator
  channels), reconnect with caretaker bot, results with revealed objectives, 12 personalities and
  10 achievements, three share cards with QR code, leaderboards, optional accounts, synth audio.

## Requirements

- Node.js 20 or newer (tested on 20.6.1) and npm.
- A C++ toolchain is only needed if `better-sqlite3` has no prebuilt binary for your platform.
- Chromium for Playwright is only needed to run the E2E tests.

## Run (production build, one process)

```bash
npm install
npm run build
npm start
# open http://127.0.0.1:8787
```

`npm start` serves the built client, the REST API and Socket.IO on port `8787`.
It also serves `/r/CODE` invite links. Restart the server after every new `npm run build`.

## Run (development)

```bash
npm install
npm run dev
# open http://127.0.0.1:5173
```

`npm run dev` starts the API on `127.0.0.1:8787` (with watch reload) and Vite on
`127.0.0.1:5173`. Vite proxies `/api` and `/socket.io` to the API.

## Commands

| Command | What it does |
|---------|--------------|
| `npm run dev` | API + Vite dev server with hot reload |
| `npm run build` | Build the client into `dist/` |
| `npm start` | Production server (static client + API + Socket.IO) |
| `npm run typecheck` | TypeScript check, no emit |
| `npm run test:unit` | Engine, bot, profile and ledger tests + 10,000-match simulation |
| `npm run test:integration` | Real server over sockets: REST, accounts, rooms, spectators, disconnect, persistence |
| `npm run test:e2e` | Playwright: browser flows and 10 socket-driven human clients (run `npm run build` first) |
| `npm run loadtest` | Local load test (in-process server, in-memory DB) |
| `npx tsx scripts/seed.ts` | Create two dev accounts in the local DB (no fake matches or scores) |

## Configuration

Copy values from `.env.example` into your environment (the server reads `process.env`; it does
not load a `.env` file by itself).

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | (unset) | Port set by some cloud platforms; takes priority over `GAME_PORT` |
| `GAME_PORT` | `8787` | HTTP / Socket.IO port when `PORT` is not set |
| `GAME_HOST` | `127.0.0.1` | Bind address (Caddy proxies HTTPS to `127.0.0.1:8787`; use `0.0.0.0` in containers) |
| `NODE_ENV` | `development` | `production` serves `dist/` (single-server mode) and uses the server port as the default public URL |
| `PUBLIC_URL` | dev `http://127.0.0.1:5173`, prod `http://127.0.0.1:<port>` | Public origin of the website (Cloudflare Pages URL in the cloud setup). Used for invite links, QR codes and, in single-server mode, canonical/Open Graph tags, `robots.txt`, `sitemap.xml` |
| `ALLOWED_ORIGINS` | `*` | Comma-separated browser origins allowed on the API and Socket.IO (set it to the Cloudflare Pages URL in the cloud setup) |
| `DATABASE_URL` | (unset) | PostgreSQL connection string (Supabase). When set, all data is stored in PostgreSQL and tables are created at first start |
| `DATABASE_SSL` | `auto` | TLS for `DATABASE_URL`: `auto` (local: off; remote: encrypted, **not verified**), `verify` (encrypted + certificate/hostname verified; use in production), `require` (encrypted, not verified) or `disable`. `verify-full`/`verify-ca` are aliases of `verify` |
| `DATABASE_SSL_CA` | (unset) | Path to a PEM CA certificate for `DATABASE_SSL=verify` (Supabase `prod-ca-2021.crt`). Oracle Linux 9 production uses `/etc/trust-nobody-ca.crt` |
| `DATABASE_PATH` | `./data/trust-nobody.db` | SQLite file, used only when `DATABASE_URL` is empty; tables are created at boot |
| `VITE_SERVER_URL` | (unset) | Client build only: URL of the game server when the page is hosted separately (Cloudflare Pages). Empty = same origin |
| `ANALYTICS_ENABLED` | `true` | Store first-party analytics events |
| `QUICK_FILL_WAIT_MS` | `6000` | How long Quick Play waits for more humans before it fills with bots |
| `DISCONNECT_GRACE_MS` | `15000` | Time before a caretaker bot plays a disconnected seat in a running match |
| `LOBBY_GRACE_MS` | `20000` | Time before a disconnected lobby member is removed |
| `ROOM_TTL_MS` | `600000` | Time a finished room is kept for viewing results |
| `ROOM_MAX` | `400` | Maximum rooms in memory; new rooms get `server_busy` above this |
| `FAST_MATCHES` | `false` | Test helper: very short round timers (used by E2E only) |

## Deploy

### Cloud setup: Cloudflare Pages + Oracle Cloud + Supabase (all free, nothing runs on your PC)

| Part | Service | What it runs |
|------|---------|--------------|
| Website | Cloudflare Pages | Static React build: HTML, CSS, JS, share image |
| Game server | Oracle Cloud Always Free (Oracle Linux 9 or Ubuntu VM) | Node.js, Fastify, Socket.IO game rooms; Caddy for HTTPS |
| Database | Supabase Free (PostgreSQL) | Accounts, profiles, match history, leaderboards, analytics |

Do the steps in this order: database → game server → website. The website build needs the server URL, and the server needs the database URL.

#### 1. Database: Supabase (free)

1. Create a project at [supabase.com](https://supabase.com) (Free plan). Pick a region near your Oracle VM and save the database password.
2. In the project, click **Connect** and copy the **Session pooler** connection string
   (`postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`).
   Replace the password placeholder (URL-encode special characters). Use the session pooler (port 5432): it works over IPv4, while the direct host is IPv6-only for new projects.
3. Download the database CA certificate: **Project Settings → Database → SSL Configuration → Download certificate** (`prod-ca-2021.crt`). Supabase's pooler certificate uses a private CA that is not in Node's trust store. The Oracle Linux 9 script installs this file and connects with verified TLS (`DATABASE_SSL=verify`).
4. Nothing else to do in Supabase. On first start the server creates its tables and turns on row level security, so only the database owner can read the data. The browser never gets a Supabase key.

Free plan limit: the project pauses after 7 days without database activity. The game server sends one small query every 6 hours to keep it active; if it was paused anyway, restore it in the Supabase dashboard.

#### 2a. Game server: Oracle Linux 9 (recommended for VM.Standard.E2.1.Micro, 1 GB RAM)

Use this for the hardened Oracle Linux 9.9 setup on an Always Free AMD micro instance (945 MiB RAM). It keeps SELinux enforcing, uses `dnf` and `firewalld` (never `ufw`), keeps source code owned by the deployment account (`opc`) and read-only for the `trustnobody` service account, installs only production dependencies as `opc` (never as root), configures verified TLS to Supabase, sets `ROOM_MAX=50` as an initial untested limit, and uses a hardened systemd unit on `127.0.0.1:8787` behind Caddy.

1. Clone the repository on the VM as your deployment user (for example `opc`) and check out `trust-nobody`:

   ```bash
   sudo install -d -m 755 -o opc -g opc /opt/trust-nobody
   sudo -u opc git clone --branch trust-nobody https://github.com/muizzzafar11/trust-nobody.git /opt/trust-nobody
   ```

   Already cloned? Update it with `sudo -u opc git -C /opt/trust-nobody pull --ff-only origin trust-nobody`.
2. Download the Supabase CA certificate (`prod-ca-2021.crt`) from **Project Settings → Database → SSL Configuration**, copy it to the VM and install it:

   ```bash
   sudo install -m 644 -o root -g root /path/to/prod-ca-2021.crt /etc/trust-nobody-ca.crt
   ```
3. Run the setup script from the repository:

   ```bash
   cd /opt/trust-nobody
   sudo bash deploy/oracle/setup-ol9.sh
   ```

   It asks for the Supabase Session pooler URL with hidden input, detects the server hostname from the existing Caddy configuration (or asks for it), and asks for the Cloudflare Pages URL. Existing values are reused when you rerun it. It backs up and validates systemd/Caddy files before changing them, keeps an existing Caddy configuration for the same domain that already proxies to `127.0.0.1:8787`, adds `http`/`https` to firewalld only if missing, and never opens port 8787 or changes SSH.
4. The script checks `http://127.0.0.1:8787/api/health`, `https://<domain>/api/health`, CORS for the Pages origin, the loopback-only bind address, env/CA permissions and secret paths.
5. For later code updates use the update script. It pulls `origin/trust-nobody`, installs dependencies, validates, restarts, checks health and rolls back automatically on failure:

   ```bash
   sudo bash /opt/trust-nobody/deploy/oracle/update-ol9.sh
   ```

Full details, security review, verification and rollback steps: [docs/DEPLOY_ORACLE_OL9.md](docs/DEPLOY_ORACLE_OL9.md).

#### 2b. Game server: Oracle Cloud Always Free (Ubuntu VM)

1. Create a free account at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/) and a Compute instance with **Ubuntu 24.04** (or 22.04).
   Free-eligible shapes: `VM.Standard.A1.Flex` (Arm; 1 OCPU / 6 GB is plenty) or `VM.Standard.E2.1.Micro`. Save your SSH key and note the public IP.
2. Open the ports in the cloud firewall: **VCN → Security Lists → Default Security List → Add Ingress Rules**:
   source `0.0.0.0/0`, TCP destination port `80`, and a second rule for `443`. (SSH port 22 is open by default.)
3. SSH into the VM, get the code and run the setup script:

   ```bash
   ssh -i <your-key> ubuntu@<VM public IP>
   git clone --branch trust-nobody --depth 1 https://github.com/muizzzafar11/trust-nobody.git trust-nobody
   cd trust-nobody
   sudo bash deploy/oracle/setup.sh
   ```

   The script asks for three things:
   - the Supabase connection string from step 1,
   - the server hostname: use `<VM public IP>.sslip.io` (for example `140.238.10.20.sslip.io`) when you have no domain, or your own domain whose A record points to the VM,
   - the Cloudflare Pages URL you will use in step 3 (you can change it later).
4. The script installs Node.js 22 and Caddy, copies the app to `/opt/trust-nobody`, writes `/etc/trust-nobody.env` (mode 600, holds the database URL), opens ports 80 and 443 in the VM firewall, and starts two systemd services: `trust-nobody` (game server on `127.0.0.1:8787`) and `caddy` (HTTPS in front of it). Caddy gets a Let's Encrypt certificate automatically. The hardened systemd unit is shared with Oracle Linux 9. The Ubuntu script keeps `DATABASE_SSL=auto` (encrypted, not verified); for verified TLS add `DATABASE_SSL=verify`, install `prod-ca-2021.crt`, and set `DATABASE_SSL_CA` manually.
5. It ends by checking `https://<domain>/api/health`. Open that URL in your browser: you should see `{"ok":true,...}`.

Useful commands on the VM: `systemctl status trust-nobody`, `journalctl -u trust-nobody -f`, `sudo systemctl restart trust-nobody`.
Oracle Always Free notes: Arm capacity is not available in every region (retry or pick another availability domain), and Oracle can reclaim idle resources.

#### 3. Website: Cloudflare Pages (free)

1. In the Cloudflare dashboard open **Workers & Pages → Create → Pages → Connect to Git**, pick the repository `https://github.com/muizzzafar11/trust-nobody` and the `trust-nobody` branch.
2. Framework preset: **None**. Build command: `npm run build`. Build output directory: `dist`.
3. Environment variables (Production):
   - `VITE_SERVER_URL` = your game server URL from step 2 (for example `https://trust-nobody-api.duckdns.org` or `https://140.238.10.20.sslip.io`)
   - `NODE_VERSION` = `22`
   - optional `PUBLIC_URL` = your final website URL when you connect a custom domain (without it the build uses the automatic pages.dev URL from Cloudflare)
4. Click **Save and Deploy**. The build takes about 1-2 minutes and gives `https://<project>.pages.dev`.
5. If that URL is not the one you gave the Oracle script, update the server and restart it. On Oracle Linux 9 rerun the setup script with the Pages URL (or run it interactively and enter the new URL):

   ```bash
   sudo TN_PAGES_URL='https://<project>.pages.dev' bash /opt/trust-nobody/deploy/oracle/setup-ol9.sh
   ```

   On Ubuntu:

   ```bash
   sudo sed -i 's#^PUBLIC_URL=.*#PUBLIC_URL=https://<project>.pages.dev#; s#^ALLOWED_ORIGINS=.*#ALLOWED_ORIGINS=https://<project>.pages.dev#' /etc/trust-nobody.env
   sudo systemctl restart trust-nobody
   ```

6. Open the Pages URL and play. Invite links, QR codes and share cards use the Pages URL.

How the split works: the page is static on Pages. The browser calls the Oracle server directly for `/api/...` and Socket.IO, using the `VITE_SERVER_URL` origin. The server allows that origin through `ALLOWED_ORIGINS` and answers CORS preflight `OPTIONS` requests. The Pages build fills canonical, Open Graph and JSON-LD tags and writes static `robots.txt`, `sitemap.xml` and `_redirects` (SPA fallback for `/r/CODE` invite links).

Search engines: after the deploy, add the site in Google Search Console and Bing Webmaster Tools and submit `https://<project>.pages.dev/sitemap.xml`. A high rank for broad terms such as "play free game online" cannot be promised.

### Single server (Docker) and local use

With `DATABASE_URL` empty the server uses SQLite. `docker compose up --build` serves the all-in-one build (page + API + Socket.IO on one origin) at http://localhost:8787. `docker build -t trust-nobody .` works on any VM with Docker. Or run `npm ci && npm run build && npm start` behind any reverse proxy that forwards WebSocket upgrades for `/socket.io`.

**Scaling:** one process owns each room in memory, so a single game server is the supported setup. Data survives restarts and deploys because it is stored in PostgreSQL. For several server instances you need sticky sessions or the Socket.IO Redis adapter; Redis is **not** implemented in this repository.

## Data, privacy and analytics

- Guests get a random token stored in `localStorage` (`tn_token`). No cookie is required. An
  account (username + password, hashed with `scrypt` and a per-user salt) is optional.
- Stored in PostgreSQL (Supabase) when `DATABASE_URL` is set, otherwise in a local SQLite file: guest
  profile and stats, accounts, finished matches with participants, ledger rows, achievements, abuse
  reports and first-party analytics events.
- Analytics events are typed and contain no chat text and no names. They are recorded only when
  `ANALYTICS_ENABLED=true`. No third-party trackers, ads or external scripts are loaded.
- Leaderboards use finished matches only. Practice is excluded. A match counts as ranked only
  when it is a Quick Play match with at least 5 human players.
- Retention metrics that the recorded events support: page views (`page_view`), play intent
  (`play_click`), matchmaking starts and cancels, match starts and completions, rematches,
  invites and shares, `return_visit` and `session_end`, plus every finished match and player.

## Tests

```bash
npm run typecheck
npm run test:unit          # includes the 10,000-match simulation
npm run test:integration
npm run build && npm run test:e2e
```

- `npm run test:integration` runs the server, CORS and socket tests on in-memory SQLite. The PostgreSQL
  store tests are skipped unless `TEST_DATABASE_URL` points to a disposable PostgreSQL database:
  `TEST_DATABASE_URL=postgresql://user:pass@host:5432/testdb npm run test:integration`.
- E2E starts its own server on `127.0.0.1:8790` with `FAST_MATCHES=true` and `data/e2e.db`.
  Delete `data/e2e.db` before a run if you want a clean database.
- Install the browser once with `npx playwright install chromium` (add `--with-deps` on Linux).
- See `docs/TEST_REPORT.md` for results, simulation statistics and load-test numbers.

## Screenshots and docs

- `docs/screenshots/`: home at 9 viewports (1920 to 320 wide), game room on mobile, lobby,
  modals, round stages, reveals, finale, results and the three share cards from a full auto-played
  match of the current build.
- `docs/GAME_RULES.md`: all rounds, outcome matrices, ties, eliminations and scoring.
- `docs/ARCHITECTURE.md`: engine, networking, persistence, scaling model, anti-cheat.
- `docs/DESIGN_SYSTEM.md`: palette, typography, components, animation, art.
- `docs/TEST_REPORT.md`: exact test results and measurements.
- `docs/KNOWN_ISSUES.md`: limits and things not verified.
- `docs/PROJECT_STATUS.md`: what is done, what is not.
- `docs/AGENTS.md` and `docs/IMPLEMENTATION_PLAN.md`: code map and delivery checklist.

## Troubleshooting

- **Port in use:** set `GAME_PORT` (and `VITE_API_TARGET` if the API moves) before you start.
- **Blank page after a new build:** a running production server caches the file list at boot.
  Restart `npm start`.
- **`better-sqlite3` load error:** run `npm rebuild better-sqlite3` with the same Node version
  that starts the server.
- **E2E cannot start:** run `npm run build` first, make sure port `8790` is free, and install
  Chromium with `npx playwright install chromium`.
- **Invite link or QR points to localhost:** set `PUBLIC_URL` to your public URL and restart.
- **Cloud page loads but stays offline:** the browser cannot reach the game server. Check that `VITE_SERVER_URL` (Cloudflare Pages variable) is the `https://` Oracle URL, and that `ALLOWED_ORIGINS` in `/etc/trust-nobody.env` is the Pages URL. Then redeploy the page or restart the server.
- **Server exits at start with a database error:** check `DATABASE_URL` (use the Supabase Session pooler string and URL-encode special characters in the password) with `journalctl -u trust-nobody -n 50`.
- **TLS certificate error (`self-signed certificate`, `unable to verify`):** with `DATABASE_SSL=verify`, install the Supabase CA certificate at the path in `DATABASE_SSL_CA` (Oracle Linux 9: `/etc/trust-nobody-ca.crt`) and restart the service. Do not work around it with `DATABASE_SSL=require` unless you accept unverified TLS.
- **Oracle Linux 9 update failed:** `update-ol9.sh` rolls back automatically. Check `journalctl -u trust-nobody -n 80` and `git -C /opt/trust-nobody log --oneline -3`; details are in `docs/DEPLOY_ORACLE_OL9.md`.
- **HTTPS does not become ready on Oracle:** check the VCN Security List (ports 80 and 443) and `journalctl -u caddy -n 30`.
- **Supabase project paused:** open the Supabase dashboard and restore the project. The game server pings the database every 6 hours so it does not pause while the server runs.
- **`data/e2e.db` holds old test data:** delete it while no E2E server is running.
