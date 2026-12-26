# TRUST NOBODY — Known Issues and Limitations

This file lists what is **not done**, **not verified**, or **limited**. Nothing here blocks local
play. Items marked *not verified* must be checked before a public launch.

## Not verified in this environment

| Item | Status | What to do |
|------|--------|------------|
| Docker image build and `docker compose up` | Not run. No Docker daemon was available on the build machine. | Run `docker compose up --build` on a host with Docker and open `http://localhost:8787`. |
| Cloud deployment (Oracle Cloud VM + Cloudflare Pages + Supabase) | Not run from the build machine (it has no cloud accounts or VM). Setup, release, rollback, status and auto-deploy scripts are included; the PostgreSQL adapter, verified TLS with a private CA, the PostgreSQL store and the drain endpoints are tested locally. | Follow `docs/DEPLOY_ORACLE_OL9.md`, open `https://<domain>/api/health`, play one match on two devices, check `journalctl -u trust-nobody`. |
| Oracle Linux 9.9 deployment automation | Not executed on an Oracle Linux 9 host. Bash syntax, ShellCheck and the local release harness pass; the real legacy-checkout migration, systemd unit/timer verification, SELinux/firewalld branches, Caddy reload, systemd limits and a real Supabase pooler with its downloaded CA were not run. | Follow the initial deployment commands in `docs/DEPLOY_ORACLE_OL9.md`; watch migration, unit validation and health output; keep a console session open. |
| Pull-based auto-deploy and release workflow | Selection, failed-tag blocking, rollback protection, explicit retry, lock contention and retention are verified by the local harness with stubbed npm/curl/systemctl and real Git; the systemd timer and `.github/workflows/release.yml` (environment approval, tag push, optional Cloudflare deploy hook) were not executed on OL9 or GitHub. | Configure the `production` environment reviewers, protect `release-*` tags, run CI and one Release workflow, and watch the timer's first checks with `status-ol9.sh` and `journalctl -u trust-nobody-autodeploy`. |
| Supabase verified TLS (`DATABASE_SSL=verify` + `DATABASE_SSL_CA`) | Verified locally with a self-signed private CA (correct CA accepted, wrong/missing CA rejected), not against a live Supabase project. Supabase's CA file must be downloaded manually from the dashboard. | Download `prod-ca-2021.crt` from Database Settings → SSL Configuration, install it as `/etc/trust-nobody-ca.crt`, and confirm the backend health check after setup. |
| GitHub Actions CI and Release workflows | Not run on GitHub. The same CI commands pass locally (Node 22). The Release workflow uses the GitHub API, `production` environment approvals and tag push permissions that can only be exercised on GitHub. | Push to `trust-nobody`, confirm CI is green, configure environment reviewers and run the Release workflow once. |
| Independent human playtest | Not done. All playtests used automated browser players and Playwright. | Run a session with 5 to 10 people. Focus on pacing, chat tone and the finale. |
| Screen reader and automated accessibility audit | Not done. Semantic HTML, ARIA labels, focus rings, colour + text + icon outcomes and reduced motion are implemented. | Run VoiceOver or NVDA and one axe scan on Home, Game Room and Results. |
| Real mobile devices and Safari / Firefox | Not tested. Layout was checked in Chromium at 320 to 1920 wide. | Test on iOS Safari and Android Chrome, including share-card download and audio. |
| Public internet latency, TLS and reverse proxy | Load tests used loopback in one process. | Run a real deployment behind HTTPS and WebSocket-capable proxy. |

## Architecture limits

- **One server instance, in-memory rooms.** Persistence has two adapters: SQLite (local/tests) and
  PostgreSQL (Supabase, cloud setup). Redis is not used, so several server instances cannot share
  rooms. Several instances would need sticky sessions or the Socket.IO Redis adapter.
- **Deployments are not zero-downtime.** Draining stops new matches and lets active matches finish
  within `DRAIN_TIMEOUT_SECONDS` (default 180 s). Restarts always lose in-memory rooms, lobbies,
  chat, quick-play queue and rate-limit state. Matches still running at timeout (or during a crash)
  are interrupted and disconnected players return to the home/lobby flow after reconnect; an old
  match cannot be resumed.
- **In-process rate limits and login lockout.** They reset on restart and are not shared across
  instances.
- **No password reset, e-mail or account recovery.** Accounts are optional username + password
  only. A guest who clears browser storage loses that guest profile unless it was registered.
- **No moderation tools.** Players can report others (stored in `reports`) and chat has a word
  filter, per-guest rate limit and a client-side mute that hides one player's chat. There is no
  admin panel and no report review screen.
- **Fixed rules.** Round order, timers, greed options and thresholds are constants in
  `src/engine/types.ts`. There is no rule editor.
- **Chat history** is an in-memory ring buffer per room and is not stored in the database.

## Concept items: decisions and limits

- **The Vault and Secret Contracts were replaced**, not added alongside. The match stays at 10 rounds:
  Round 4 is The Traitor and Round 6 is The Sacrifice. The old rounds and their `vault` / `contracts`
  protocol values are removed.
- **Spy** is adapted. The pitch said "privately see one player's previous decision". All decisions are
  already public at each reveal, so the Spy instead privately sees one other active player's
  **secret objective** (random target, chosen by the server).
- **Protector** is an automatic secret shield: it fires the first time the ward would be eliminated
  in a Democracy round while the Protector survives that round. The player does not choose when to
  use it.
- **The Billionaire** target is **$150,000**, not the pitch's $300,000. Before the finale the maximum
  possible secured balance is exactly $300,000 (Greed $100k + Betrayal $50k + Traitor $150k), which
  made the objective practically unreachable (about 0.02% of randomly played seats). In the
  10,000-match simulation about 2.25% of seats now complete it; skilled players can aim for it.
- **Secret objectives are a fixed set** of five types, two copies each. There is no custom-objective
  or room setting for them, and they do not change the main survival rules.
- **Not built from the concept pitch** (outside this request): proximity voice chat, in-game screenshot
  sharing, automatic highlight clips, spectator predictions, extra game modes (Chaos, Tournament,
  Streamer), cosmetics shop. The existing modes are Quick Play, Private room, Practice and Spectator.
- **Protector shield count:** two Protectors can never share the same ward unless every other seat
  is already taken (wards are distinct when possible).
- **Objective bonuses are paid at the results screen** (minted into `bonus`), so they never affect
  Auction bidding or any in-match balance. The Billionaire check runs at the start of Round 10.

## Test coverage gaps

- **Ten-human matches in E2E** ("split + split" and "both steal") use ten real Socket.IO human
  clients against the real server, not ten browser windows. The browser E2E tests use one human
  plus bots (Practice) and two humans plus bots (Private, Quick Play, reconnect).
- **Spectator mode** is covered by integration tests (join, secret isolation, spectator chat,
  blocked actions) and by the client code, but there is no browser E2E test that opens the
  spectator view.
- **Ranked leaderboard** requires Quick Play with 5 or more humans. Automated browser tests use
  fewer humans, so the ranked path is checked by unit and integration tests, not by a browser run.
- **Normal-duration match** was auto-played end to end in a real browser with the previous rule
  set and with the current rule set (see `docs/TEST_REPORT.md`). Fast timers are used for most
  automated runs, so real-time pacing at normal speed is not covered by every test.
- **The Traitor round, The Sacrifice round and the three auction powers** are covered by unit tests,
  the 10,000-match simulation, and the scripted 10-human E2E matches. The browser E2E practice and
  private matches also pass through them a with real UI. Because the Protector shield can change who is eliminated, the two scripted 10-human E2E tests assert structural invariants (conservation, eliminations per round, split/steal outcomes) rather than fixed player names or exact balances.
- **Load test** (`npm run loadtest`) uses an in-process server, an in-memory database, loopback
  sockets and fast timers. It measures server logic and fan-out, not real bandwidth or a shared
  database.

## UI and behaviour limits

- **Small screens (420 px and narrower):** seat plates hide the CPU/persona tag to keep names
  readable; the full persona is still visible in reveals and results. On 320 px wide screens the
  room is dense by design.
- **Share cards:** the three PNG cards (1080x1920, 1080x1080, 1200x630) are drawn on canvas.
  Mobile browsers that ignore the `download` attribute may open the image instead of saving it;
  the interface also offers native share (where supported) and copy link.
- **QR library** (`qrcode`) is loaded lazily on first use, so the first QR render needs a moment.
- **Sound** starts only after the first click or tap, as browsers require. The ambient loop and
  effects are synthesised in the browser with WebAudio; there are no audio files.
- **Screenshots** in `docs/screenshots/` were captured with Chromium in a headless shell on the
  current build. Home files are kept from the previous pass (the Home screen did not change).
  Modals (new How to Play), lobby and the mobile game room (greed, locked, chat at 360/320) were
  re-captured. The normal-speed sequence (`v3-reveal-1` ... `v3-reveal-9`, `v3-finale-pulse/flip/outcome`,
  `v3-results`, `v3-results-full`, `v3-card-*`, `v3-round-*`) comes from one normal-duration
  auto-played match at 1440x900. Decision stages for later rounds (`v3-stage-*`, `v3-m390-stage-*`,
  `v3-m320-stage-*`) and the mobile results pages come from fast-timer matches because the
  normal-speed QA player was eliminated early and watched the rest as a spectator.
  Old `v2-*` files that showed The Vault and Secret Contracts were deleted.
- **Avatars and art** are original SVG drawn in code; there are no raster art assets and no
  user-uploaded images.
- **Invite links** (`/r/CODE`) put the room code in the URL path. The client reads it after
  auth and joins the room, or opens the spectator view if the match has started.

## Environment notes

- The production server reads the built `dist/` file list at start. Restart it after every
  `npm run build` in single-server mode. In the Oracle Cloud split setup, Cloudflare Pages serves
  the built site and the Oracle server only answers `/api` and Socket.IO.
- Node.js 22.12 or newer is required (`@fastify/static` 11 uses `require(esm)`); CI and the Oracle
  VM use Node.js 22. The local macOS Node 20.6.1 cannot run the upgraded server; use Node 22 for
  local tests/builds. `npm audit` reports 0 vulnerabilities for production and development.
- On Oracle Linux 9 the layout is `/opt/trust-nobody/repository` plus `releases/`, `current`,
  `previous`, `shared/`; use `/opt/trust-nobody/repository/deploy/oracle/` for `setup-ol9.sh`,
  `release-ol9.sh`, `update-ol9.sh`, `rollback-ol9.sh` and `status-ol9.sh` after migration.
  `ROOM_MAX=50` and the app/deployment cgroup limits are an untested baseline for the 945 MiB VM.
- On the build machine, port `8787` was used for the local production server and `8790` for E2E.
  Both are configurable.
