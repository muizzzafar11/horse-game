# TRUST NOBODY — Implementation Plan & Checklist

Status legend: [x] done and verified, [~] done with documented deviation, [ ] not done.

## Phase 1 — Planning and architecture
- [x] Repository inspected; old project removed
- [x] Architecture + folders (`src/engine`, `src/bots`, `src/shared`, `src/server`, `src/client`, `tests`, `scripts`, `docs`)
- [x] Shared types (`src/engine/types.ts`, `src/shared/protocol.ts`)
- [x] Match state machine (`src/engine/match.ts`) and ledger (`src/engine/ledger.ts`)
- [x] Visual design language (`docs/DESIGN_SYSTEM.md`)

## Phase 2 — Game engine
- [x] Rounds 1–10, outcome matrices, timeout defaults
- [x] Voting (vote-2, vote-1, runoff), tie resolution, immunity, auction + sealed rebid
- [x] Elimination, final settlement, burned currency, odd remainder rule
- [x] Stats, deterministic personalities (12), XP/levels, 10 achievements
- [x] Unit tests for every matrix, ties, conservation, timeouts, bots, profile
- [x] 10,000-match seeded simulation (all invariants checked)

## Phase 3 — Multiplayer backend
- [x] Rooms: quick queue, private (code/invite), practice, spectator
- [x] Host controls, kick, host migration, bots toggle, duration toggle
- [x] Reconnection with token, caretaker bot after grace, restore on return
- [x] Server-authoritative timers, versioned state, idempotent actions, Zod validation
- [x] Recipient-specific serialization, channel-checked chat + rate limit + filter + mute/report
- [x] SQLite persistence: guests, accounts, matches, participants, round results, ledger, achievements, reports, analytics, leaderboards
- [x] REST: health, stats, characters, config, leaderboard, me, register, login; static serving with SPA fallback
- [x] Integration tests (7 scenarios, including the 5-human ranked leaderboard)

## Phase 4 — Bot intelligence
- [x] 10 personas, memory of public events, contextual decisions (no hidden info access)
- [x] Contextual preset chat with varied timing and anti-spam
- [x] Configurable skill parameter in engine; caretaker uses bot decisions

## Phase 5 — Visual assets and design system
- [x] Original logo/emblem/wordmark, icons, vault backdrop
- [x] 16 original SVG characters with 6 moods and idle/blink/talk/bob animations
- [x] CSS/SVG 2.5D room: elliptical table, 10 seats, prize pool, money stacks, spotlights, particles
- [x] Reusable components: buttons, cards, modals, toggles, countdown, ticker, chat

## Phase 6 — Frontend
- [x] Homepage, Lobby, Game Room, all round interfaces, chat, spectators, Results, modals (how/leaderboard/settings/account)
- [x] Share studio (3 card formats, QR, download, native share, copy link)

## Phase 7 — Animations and polish
- [x] Round reveals (greed meter, pair cards, votes, vault door, auction), finale sequence, confetti, reduced motion
- [x] WebAudio sound system: volume/mute, persistent prefs, unlock on interaction, all cue hooks

## Phase 8 — Progression and social systems
- [x] Statistics, achievements, leaderboards, guest→account linking, cosmetics
- [x] Rematch, invitations, challenge link copy

## Phase 9 — Testing and QA
- [x] Unit + simulation (see TEST_REPORT.md)
- [x] Integration
- [x] Playwright E2E (practice, private + rematch, quick, disconnect/reconnect, 10 socket humans, steal+steal, split+split)
- [x] Browser visual QA with screenshots at 9 viewports + design passes
- [x] Controlled local load test (scripts/load-test.ts)

## Phase 10 — Final refinement
- [x] Chat header/quick-chip layout, share-card landscape overlap, duplicate bot names, 320px home overflow fixed
- [x] Mobile game room / results verified at 390 and 320 widths
- [~] Finale and reveal "glamour" screenshots verified from normal-duration run
- [ ] Independent human playtest (not possible in this environment; documented)

## Phase 11 — Delivery
- [x] README, AGENTS, PROJECT_STATUS, DESIGN_SYSTEM, GAME_RULES, ARCHITECTURE, TEST_REPORT, KNOWN_ISSUES
- [x] Dockerfile, docker-compose.yml, CI workflow, .env.example, seed command, load test
- [~] Docker build/compose not executed (no Docker daemon in this environment)
- [x] Final delivery report

## Phase 12 — Concept update: secret objectives and missing rounds/powers
- [x] Round 4 replaced by **The Traitor** (secret role, 3 non-traitor votes, $150,000 from pool, no elimination)
- [x] Round 6 replaced by **The Sacrifice** (volunteer leaves, +$250,000 minted; nobody volunteers → $100,000 burn)
- [x] Auction sells three powers: Immunity, Spy (sees one hidden objective) and Double Vote (counts twice in Final Judgment)
- [x] Round 7 always cuts the table to 4 (1 elimination after a Sacrifice, else 2)
- [x] Five secret objectives × 2 copies, hidden until results, bonuses minted by the house (not from the pool)
- [x] Economy invariant extended: `startingPool + minted = pool + burned + secured + bonus`
- [x] Client: Traitor/Sacrifice/Auction stage controls, new reveal views, intel bar, objectives on results, updated How-to-Play
- [x] Tests updated and extended: 65 unit tests (incl. objectives, traitor, sacrifice, powers, shields), 10,000-match simulation, 7 integration, 6 E2E
- [x] Docs and screenshots refreshed
- [~] Prototype concepts not adopted as rules: Spy sees a secret objective (not a "previous decision"); Protector is an automatic shield; Billionaire target tuned to $150,000; voice chat, highlight clips, extra game modes remain out of scope
