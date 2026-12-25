# AGENTS.md — Working on TRUST NOBODY

Persistent project memory for any developer or coding agent. Read this before changing code.

## Ground rules
- All game rules, money, timers and random outcomes are **server-authoritative** (`src/engine`, `src/server`). The client only sends intentions (`match.action`) and renders `state` from the server. Never trust or compute balances in the browser.
- Never send hidden information (other players' unrevealed choices, private chat, other players' secret objectives, the Traitor's identity, the Spy report) to a client that is not entitled to it. Use `MatchEngine.viewFor(recipientId)` — do not filter secrets in React.
- Money is integer USD. Every movement goes through the ledger in `src/engine/ledger.ts`. The conservation invariant `startingPool + minted = pool + burned + sum(secured) + sum(bonus)` is asserted in the engine (`checkInvariant`); keep it true. `minted` only grows from the Sacrifice grant and completed objective bonuses; objectives never touch the pool.
- Keep `src/engine` free of I/O, sockets and real timers so it stays unit-testable.
- Characters are cosmetic only. Nothing cosmetic may change payouts, odds or timers.
- All money is fictional. No purchases, no withdrawals, no real-money gambling.
- Write in simple, direct English in UI copy. Do not fabricate live numbers; `/api/stats` reports real in-memory counters only.
- CSS is handwritten in `src/client/styles/*.css` (imported by `src/client/styles.css`). No CSS framework. Keep files small enough to edit safely.
- Do not add external assets you cannot license. Fonts come from Google Fonts with fallbacks; audio is synthesised with WebAudio.

## Commands
```bash
npm install                 # install dependencies (Node 20+)
npm run dev                 # Vite (5173) + API server (8787) with proxy
npm run build               # production client build -> dist/
npm start                   # production server serving dist/ + API on 8787
npm run typecheck           # tsc --noEmit
npm run test:unit           # engine, bots, profile + 10,000-match simulation
npm run test:integration    # real server + socket clients (in-memory SQLite, fast timers)
npm run test:e2e            # Playwright (auto-starts scripts/e2e-server.ts on 8790)
npx tsx scripts/seed.ts     # create local dev accounts (no fake matches)
npm run loadtest -- --clients 20 --waves 2
```
Start a fast server for manual QA: `FAST_MATCHES=true GAME_PORT=8788 NODE_ENV=production DATABASE_PATH=/tmp/tn.db npx tsx src/server/index.ts`.
QA capture helpers: `scripts/qa-play.ts` (auto-plays one Practice match and saves screenshots), `scripts/qa-shots.ts` (homepage at all viewports), `scripts/qa-screens.ts` (lobby and modals), `scripts/find-overflow.ts` (finds horizontal overflow at 320px).
Note on test helpers: `tests/unit/helpers.ts` has `noShields(eng)` to neutralise Protector shields when a test asserts exact eliminations; `tests/unit/engine.test.ts` has a `Secret objectives` block that forces objectives by writing `player.objective` / `player.ward` directly.

## Where things live
- Rules + tunables: `src/engine/types.ts` (`DURATIONS_NORMAL`, `DURATIONS_FAST`, `GREED_OPTIONS`, `GREED_LIMIT`, `OBJECTIVES`, `OBJECTIVE_MANIPULATOR_NEEDED`, `OBJECTIVE_BILLIONAIRE_TARGET`, `TRAITOR_BONUS`, `TRAITOR_VOTES_NEEDED`, `SACRIFICE_GRANT`, `SACRIFICE_BURN`, `AUCTION_POWERS`, `ROUND_SEQUENCE`, `ACHIEVEMENTS`, `BOT_PERSONAS`), `src/engine/match.ts` (state machine, objectives, traitor, sacrifice, auction powers, protector shields), `src/engine/ledger.ts` (payouts; types include `mint` and `objective_bonus`).
- Bots: `src/bots/bot.ts` (`chooseBotAction`, `pickBotMessage`, `chooseBotChatDelay`).
- Networking: `src/server/rooms.ts` (events, validation, timers, caretaker, chat), `src/server/index.ts` (`buildServer`, REST, static), `src/client/net.ts` (client socket/API).
- DB: `src/server/db.ts` (schema migration + queries). All SQL is parameterised.
- Client state: `src/client/store.ts`. Screens: `src/client/screens/*`. Reusable UI: `src/client/components/*`.
- Share cards: `src/client/share.ts`. Character art: `src/client/art/Characters.tsx`. Brand/icons: `src/client/art/Brand.tsx`.

## Invariants to test after changes
1. `npm run typecheck` clean.
2. `npm run test:unit` — must include the 10,000-match simulation (`tests/unit/simulation.test.ts`).
3. `npm run test:integration`.
4. `npm run test:e2e` (needs `npm run build` first; requires Playwright Chromium).
5. If you rebuild `dist/`, restart a running `npm start` server (the static plugin caches the file list at boot) — or use `npm run dev`.

## Decisions already made (do not relitigate without cause)
- SQLite via `better-sqlite3` instead of PostgreSQL/Prisma, and in-process room state instead of Redis: the local environment has no Docker/Postgres/Redis. `Store` and `RoomManager` isolate persistence/coordination so they can be swapped.
- React 18 + Vite + zustand + handwritten CSS; CSS/SVG 2.5D room instead of PixiJS/Three.js.
- Socket.IO for realtime; REST for profile/leaderboard/account endpoints.
- Private rooms: bots on by default; with bots off the host needs 10 humans. Only Quick Play with ≥ 5 humans is ranked.
- Audio is fully synthesised in `src/client/audio.ts`; there are no audio files to license.
- Extra server config `fastMatches` (`FAST_MATCHES=true`) exists only for tests.
- Test-only scripts (`tests/e2e/sock.ts`, `scripts/e2e-server.ts`, `scripts/qa-*.ts`) are not part of the production bundle.

## Known gaps
See `docs/KNOWN_ISSUES.md`. Update `docs/PROJECT_STATUS.md` and `docs/TEST_REPORT.md` when you finish work.
