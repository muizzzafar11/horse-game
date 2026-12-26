# TRUST NOBODY — Architecture

## Overview

Single TypeScript repository, one Node process per deployment (stateless HTTP + stateful rooms in memory + PostgreSQL or SQLite persistence).

```
src/
  engine/      Pure game engine: types, characters, seeded RNG, ledger, profile/XP/achievements, match state machine
  bots/        Behavioural bot engine (10 personas, memory of public events, contextual chat)
  shared/      Network protocol TypeScript types
  server/      Fastify + Socket.IO server: store.ts (store contract), db.ts (SQLite), pgStore.ts (PostgreSQL / Supabase), rooms.ts (RoomManager), index.ts (HTTP + bootstrap)
  client/      React 18 + Vite SPA: store (zustand), net (socket + API), audio (WebAudio synth), share (canvas cards),
               art/ (SVG characters, brand, icons), components/, screens/, styles/ (handwritten CSS, no framework)
tests/
  unit/        Vitest: engine matrices, Traitor/Sacrifice/Auction powers, secret objectives, ties, ledger, bots, profile, 10,000-match simulation
  integration/ Vitest + socket.io-client: full multiplayer server tests (including drain/auth tests and PostgreSQL store tests)
  deploy/      release-harness.sh: local stubbed tests for release, rollback, lock and auto-deploy scripts
  e2e/         Playwright: real browser flows + 10 simulated human socket clients
scripts/       load-test.ts, seed.ts, e2e-server.ts, QA capture helpers
deploy/oracle/ Oracle Linux 9 / Ubuntu setup, release, rollback, status and auto-deploy scripts
docs/          Rules, architecture, design system, testing, status, known issues, Oracle Linux 9 deployment guide, screenshots
```

The engine has no I/O, no timers and no sockets. It is driven by explicit `now` timestamps and produces recipient-specific views.

## State machine (engine)

`MatchEngine` steps: `intro | discussion | action | voting | runoff | rebid | decision | reveal | results`. Each round starts with `intro`, then moves to its input steps:
- Greed / Betrayal / Auction: `intro → action → (rebid) → reveal`
- Democracy: `intro → discussion → voting → (runoff) → reveal`
- The Traitor: `intro → discussion → voting → reveal`
- The Sacrifice: `intro → discussion → action → reveal`
- Final Judgment: `intro → voting → (runoff) → reveal`
- Ultimate Betrayal: `intro → discussion → decision → reveal → results`

Public state carries `step`, `round`, `deadline`, `phaseStartedAt`, `version`, `players` (including `doubleVote`), `pool`, `burned`, `minted`, `you`, `reveal`, `history`, `timeline` and `results` at the end.

Every movement goes through the ledger (`ledger.ts`). Ledger types: `withdrawal`, `payout`, `burn`, `auction_payment`, `remainder`, `mint`, `objective_bonus`. `checkInvariant()` asserts `startingPool + minted = pool + burned + sum(secured) + sum(bonus)` after every phase in tests and simulations. All money is integer USD.

`viewFor(recipientId, opts?)` (in the engine) returns only:
- public data (players, active flags, secured balances, pool, burned, minted, round, deadline, lock flags),
- the viewer's own private data: submitted choice, partner identity (Betrayal pair or final rival), own secret objective (plus ward id for a Protector), Traitor role only during The Traitor round if the viewer is the Traitor, Spy report if the viewer won Spy, `rebidPower` during a sealed rebid,
- reveal data only when the round is actually revealing,
- `results` only when the match is finished.

Hidden choices, other players' locks, other players' objectives, the Traitor's identity and Spy reports never leave the server before they are meant to. Reveals and the results screen are the only places where objectives become public.

## Networking

- Socket.IO (websocket + polling fallback). In single-server mode it shares the origin of the built client; in the cloud setup the static page (Cloudflare Pages) connects to the server origin from `VITE_SERVER_URL`, allowed by `ALLOWED_ORIGINS` and CORS (including `OPTIONS` preflight). REST for `/api/health`, `/api/stats`, `/api/characters`, `/api/config`, `/api/leaderboard`, `/api/me`, `/api/register`, `/api/login`.
- Client → server events (all with acknowledgements): `auth`, `profile.set`, `quick.play`, `quick.cancel`, `practice.start`, `room.create`, `room.join`, `room.leave`, `room.setSettings`, `room.kick`, `room.start`, `room.rematch`, `room.state`, `match.action`, `chat.send`, `chat.typing`, `player.report`, `analytics.event`.
- Server → client: `room` (lobby view), `state` (recipient-specific public state), `chat`, `typing`, `toast`, `profile`, `kicked`.
- Guest sessions use a random 256-bit token (header `x-guest-token` for REST, `auth` payload for sockets); no cookies are required, so the client can run on a static host with a separate API origin (`ALLOWED_ORIGINS`).
- Timestamps: the server sends `serverNow` in every state; clients keep a clock offset and render countdowns locally without per-second broadcasts. Only phase changes emit events.
- Internal deployment control (loopback only, not for browsers): `POST /api/internal/drain`, `POST /api/internal/drain/cancel`, `GET /api/internal/status`. They require `DEPLOY_TOKEN` in `x-deploy-token` (empty token disables them with 404), reject any request carrying proxy headers, require a loopback peer and use constant-time comparison. Caddy blocks `/api/internal/*` with 404 in the template. A token mismatch gets 403.

### RoomManager (server/rooms.ts)
Owns rooms (`quick`, `private`, `practice`), membership, host migration, quick-match queue, chat, rate limits, reports, bot pacing and the 500 ms ticker that:
- advances timers / closes phases (engine `tick(now)`),
- lets bots act (each bot has a plan + scheduled decision time, generated only from its own public view),
- sends caretaker actions for disconnected players after `DISCONNECT_GRACE_MS`,
- finalizes finished matches: computes results, persists to the database (PostgreSQL or SQLite), emits results state.

Draining: `RoomManager.draining` (set through the internal deploy endpoint) refuses new quick, practice, room-create/new-member join, start and rematch requests with `server_draining`, while existing matches continue and reconnect/auth keep working. Deployment scripts drain active matches up to a configurable timeout before restarting. In-memory rooms and match state are lost on restart; there is no zero-downtime mode.

Reconnection: a socket disconnect marks the member disconnected (seat stays, a caretaker bot plays the seat after the grace period). Reconnecting with the same token rebinds the socket; the player receives fresh lobby + state (results included). In the lobby a disconnected member is removed after `LOBBY_GRACE_MS`, with host migration to the next connected human.

### Serialization and anti-cheat
- `match.action` validates: authenticated, member of a running room, active player, correct phase/input kind, deadline not passed, not already submitted (idempotent), value shape via Zod and per-round rules. Duplicate submissions are acknowledged without double effect.
- Chat: channel eligibility checked first (pair/spectator/public), text sanitized (`sanitizeText`), profanity-filtered, length-capped, rate-limited per guest.
- REST: uploads not accepted; JSON bodies limited to 32 KB; passwords hashed with `scrypt` + per-user salt; error responses are generic codes (`bad_credentials`, `rate_limited`, …); structured logs exclude tokens and chat text.
- Headers: `nosniff`, `referrer-policy` on API; static files via `@fastify/static`; SPA fallback to the page template. Two SEO build modes: with `PUBLIC_URL` or `CF_PAGES_URL` set (Cloudflare Pages), Vite fills canonical, Open Graph and JSON-LD tags from `__SITE_URL__` and writes static `robots.txt`, `sitemap.xml` and `_redirects` (SPA fallback for `/r/CODE`); without them (single server), Vite renames the file to `dist/index.template.html` and the server injects `PUBLIC_URL` at runtime and serves `/robots.txt` and `/sitemap.xml`.

## Persistence (PostgreSQL on Supabase, or SQLite for local use)

Two adapters implement the `DataStore` contract in `server/store.ts`; `RoomManager` and the REST routes await either one:
- `pgStore.ts`: PostgreSQL through `pg`, used when `DATABASE_URL` is set (Supabase in the cloud setup). Tables, indexes and row level security are created on first start (`init`). BIGINT and aggregate values are converted from strings to numbers. `DATABASE_SSL=auto` encrypts connections to remote hosts without verifying the certificate (legacy/local); `verify` checks the certificate and hostname, using Node's CA store plus `DATABASE_SSL_CA` (Supabase's private CA `prod-ca-2021.crt`); `require` encrypts without verification; `disable` turns TLS off. SSL-related URL parameters are stripped so the chosen mode cannot be overridden by the URL. Oracle Linux 9 production uses `DATABASE_SSL=verify` with `/etc/trust-nobody-ca.crt`. A keep-alive query runs every 6 hours so a free Supabase project stays active. If a legacy `auto`/`require` mode produces an unverified remote TLS connection, `PgStore` logs a warning at startup so verification is never silently bypassed.
- `db.ts`: SQLite through `better-sqlite3`, used when `DATABASE_URL` is empty (local development, tests, single-host Docker). WAL mode; schema created and extended at startup (`ensureColumn`).

Tables: `guests`, `matches`, `match_players`, `ledger`, `achievements`, `reports`, `analytics` (+ indexes on guest, match, ended_at, analytics name/time).

- Columns added for the current rules: `matches.minted`, `match_players.bonus`, `match_players.objective`, `match_players.objective_done`.
- Whole match persistence happens in one transaction (`recordMatch`): match row (including `minted` and `burned`), participants (with stats, personality, final flags, bonus and objective result), ledger rows (including `mint` and `objective_bonus`), achievements, guest XP. Profile stats are computed from the stored rows.
- Leaderboards are SQL aggregates: daily / weekly / all-time; categories: earnings, single, betrayals, cooperative, finalist rate; practice excluded; ranked requires `ranked = 1` (quick match with ≥ 5 humans). Both stores share `shapeLeaderboard` for the ranking rules.
- Analytics events are stored without private content; can be disabled (`ANALYTICS_ENABLED=false`).

## Scaling model

- One process owns a match; rooms are in memory, so horizontal scaling needs sticky sessions or the Socket.IO Redis adapter. Persistence is shared through PostgreSQL (`PgStore`); Redis is not implemented.
- Memory: rooms are deleted on expiry (`ROOM_TTL_MS` after finish; lobby grace; empty rooms immediately). No unbounded per-room chat history (capped ring buffer) or timers.
- Measured concurrency: see `TEST_REPORT.md` (local load test).

## Deployment and release model (Oracle Linux 9)

- Layout: `/opt/trust-nobody/repository` (git checkout owned by `opc`), `releases/<commit-sha>` (isolated, prepared releases), `current` and `previous` (root-owned symlinks switched atomically), `shared` (history and legacy migration backup). The systemd service runs with `WorkingDirectory=/opt/trust-nobody/current`; the runtime account `trustnobody` can read releases but cannot modify them. Dependencies are installed as `opc` only.
- New releases are extracted with `git archive` into an isolated directory, installed with `npm ci --omit=dev`, validated by importing the server entry point, drained, activated with an atomic symlink rename, restarted and health-checked. A failed health check restores the previous symlink and restarts it without reinstalling dependencies. The last three releases are retained.
- `release-ol9.sh` deploys a ref/commit/tag manually. `rollback-ol9.sh` rolls back to `previous` or a prepared commit/tag and never reverses database migrations. `status-ol9.sh` reports active/previous releases, history, state, timer and health.
- Pull-based CI/CD: GitHub Actions CI (Node 22) runs typecheck, build, unit, integration, Playwright E2E, production/dev npm audits, bash syntax, ShellCheck and the release harness. The `Release` workflow is manually dispatched from `trust-nobody`, requires the commit to be the branch tip with a successful CI push run, waits on the `production` GitHub Environment (required reviewers), re-verifies and pushes a `release-YYYYMMDD-HHMMSS` tag. The server's systemd timer (`trust-nobody-autodeploy.timer`, default every 5 minutes) only runs `git fetch` over public HTTPS as `opc` and deploys newer approved tags on the branch. Failed/rolled-back releases are blocked by state until a newer tag supersedes them or an operator explicitly retries. The server stores no GitHub credentials and exposes no SSH to GitHub.
- Full deployment, migration, limiting, draining and operational details: `docs/DEPLOY_ORACLE_OL9.md`.

## Client

- Zustand store holds session, lobby, recipient-specific state, chat, settings (localStorage), clock offset.
- Game Room shows an **intel bar** above the stage panel with the player's secret objective (expandable description), Traitor role, Spy report and Double Vote token. Seats show a ×2 badge for a Double Vote holder and a crown for Immunity.
- `App.tsx` routes by state: not authed → splash; state.results → Results; state → GameRoom; lobby → Lobby; else Home. `/r/CODE` path auto-joins after auth.
- Rendering: hand-built SVG characters (16) with moods and CSS animations; CSS/SVG 2.5D game room; canvas share cards (1080×1920, 1080×1080, 1200×630) with QR code and SVG character rasterisation; WebAudio synthesised sound effects and ambient loop (no external audio files); `prefers-reduced-motion` and a settings toggle reduce animation; lazy-loaded QR library.
- Accessibility: semantic buttons, ARIA labels/live regions, keyboard focus rings, text + icon + colour for outcomes, reduced motion, touch targets ≥ 40px on mobile.

## Configuration

See `.env.example`. Server-only secrets stay in env, including `DATABASE_URL` and the loopback deployment token `DEPLOY_TOKEN` (empty disables internal deploy endpoints; never shipped to the browser). The build is a static `dist/` folder served by Fastify, or by any static host (set `VITE_SERVER_URL` to the API; see README deployment section). Oracle Linux 9 auto-deploy settings live in `/etc/trust-nobody-autodeploy.conf`.
