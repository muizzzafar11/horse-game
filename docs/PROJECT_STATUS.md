# TRUST NOBODY — Project Status

Status date: 2026-12-25. Version 1.0.0 (+ concept update: secret objectives and missing rounds/powers).

## Summary

The game is complete and playable in a browser on a local machine or a single host.

- One Node process serves the React client, REST API and Socket.IO.
- All 10 rounds, the finale, elimination, ledger and conservation rules are implemented. The match
  keeps 10 rounds: Round 4 is **The Traitor** and Round 6 is **The Sacrifice** (they replace the
  earlier Vault and Secret Contracts rounds). Round 7 always cuts the table to four players.
- **Secret objectives**: five hidden objectives, two copies each (Loyalist, Manipulator, Billionaire,
  Protector, Double Agent). Bonuses are paid by the house at results and never touch the prize pool.
- **The Auction** sells three powers: Immunity, Spy (sees one hidden objective) and Double Vote
  (counts twice in Final Judgment).
- Quick Play, Private rooms with invite links, Practice, spectators, chat, reconnect with
  caretaker bot, results (with revealed objectives), share cards, leaderboards, achievements, stats
  and optional accounts work.
- Data is stored in PostgreSQL (Supabase) when `DATABASE_URL` is set, or in SQLite otherwise. Both
  adapters create their tables automatically; SQLite also migrates old files
  (`matches.minted`, `match_players.bonus`, `match_players.objective`, `match_players.objective_done`).

## What works (verified)

| Area | Evidence |
|------|----------|
| Rules engine and ledger | 72 unit tests pass (59 engine, 5 bots, 1 simulation, 7 PostgreSQL TLS option tests), including The Traitor, The Sacrifice, three auction powers, all five secret objectives, Protector shields and a 10,000-match seeded simulation with the extended invariant checked |
| Multiplayer server | 7 server integration tests pass: REST, accounts, private rooms, host migration, spectators, chat isolation, disconnect/caretaker/reconnect, persistence, Quick Play, rematch, and the ranked leaderboard with 5 humans. 2 split-hosting CORS tests pass; 5 PostgreSQL store tests pass against a local PostgreSQL 17 server |
| Browser flows | Playwright 6/6: Practice with share cards, Private room with invite link and rematch, Quick Play, disconnect and reconnect, 10-human split + split, 10-human both steal |
| Normal-speed full match | A normal-duration browser run played all rounds to results with zero console or page errors (see `docs/TEST_REPORT.md`) |
| Visual layout | Home at 9 viewports; game room and stage panels at 1440, 390 and 320; no horizontal scroll in the captured mobile layouts |
| Load | 50 concurrent sockets x 2 waves = 100 matches, 0 errors, action round trip p95 9 ms on loopback |
| Build | `npm run build`, `npm run typecheck` pass |

Exact numbers are in `docs/TEST_REPORT.md`.

## What is not verified

- Docker build and `docker compose up` (no Docker daemon on the build machine).
- The GitHub Actions workflow on GitHub.
- A playtest with real people, screen readers, iOS Safari, Android Chrome and Firefox.
- The live cloud deployment (Oracle Cloud VM + Cloudflare Pages + Supabase): setup scripts and
  configs are provided for Ubuntu and Oracle Linux 9, but they were not run on a cloud VM. The
  PostgreSQL adapter and verified TLS with a private CA are tested against local PostgreSQL 17.
- Oracle Linux 9.9 hardening (`deploy/oracle/setup-ol9.sh`, `update-ol9.sh`, `systemd-analyze`,
  SELinux/firewalld branches) was not executed on an Oracle Linux host.

## Deviations and design decisions

- **Database:** SQLite through `better-sqlite3` for local use and tests; PostgreSQL through `pg` for
  the cloud setup (Supabase), with `DATABASE_SSL=verify` + `DATABASE_SSL_CA` on Oracle Linux 9.
  Redis is not used.
- **Scaling:** one process only. No multi-instance setup.
- **Ten-human E2E:** the two 10-human matches use Socket.IO clients, not 10 browser windows.
- **Art:** characters, logo, icons and room are original SVG drawn in code.
- **Round swaps:** The Vault and Secret Contracts were replaced by The Traitor and The Sacrifice to
  keep a 10-round match that matches the pitch. The old `vault` / `contracts` protocol values are gone.
- **Spy power:** reveals another player's hidden objective (the pitch's "previous decision" is
  already public at every reveal).
- **Protector:** the shield is automatic (fires the first time the ward would be eliminated in a
  Democracy round while the Protector survives); it also completes if the ward reaches the final two.
- **Billionaire target:** $150,000 instead of the pitch's $300,000, because $300,000 was the absolute
  maximum possible before the finale (only reachable by maxing Greed, Betrayal and the Traitor bonus
  at once). The name and role are unchanged.

## Not built (out of scope for this delivery)

- Admin or moderation dashboard, report review tools.
- Password reset and e-mail.
- Rule editor or custom room rules, custom secret objectives.
- Match chat history in the database.
- Redis adapter and multi-instance room scaling.
- Concept extras: proximity voice chat, screenshot sharing, automatic highlight clips, extra game
  modes (Chaos, Tournament, Streamer).

## How to run

```bash
npm install
npm run build
npm start        # http://127.0.0.1:8787
```

For development use `npm run dev` (http://127.0.0.1:5173). See `README.md` for configuration,
Docker, tests and troubleshooting.
