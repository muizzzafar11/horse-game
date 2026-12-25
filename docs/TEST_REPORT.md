# TRUST NOBODY — Test Report

Date: 2026-12-25. Build: `index-DW19MSEB.js` / `index-B87zMIkw.css` (after the concept update:
secret objectives, The Traitor, The Sacrifice, three-power Auction).
Environment: macOS (darwin, arm64), Node v20.6.1, npm 10.8.3, Playwright 1.48.2 with headless
Chromium, SQLite through `better-sqlite3`. No Docker daemon was available.

## Results summary

| Check | Command | Result |
|-------|---------|--------|
| Typecheck | `npm run typecheck` | Pass, exit 0 |
| Build | `npm run build` | Pass. `index-DW19MSEB.js` 388.71 kB (gzip 115.63 kB), CSS `index-B87zMIkw.css` 107.67 kB (gzip 22.02 kB), lazy QR chunk 24.53 kB (gzip 9.56 kB) |
| Unit + simulation | `npm run test:unit` | **65 / 65 pass**, 3 files; simulation 16.8-17.5 s |
| Integration | `npm run test:integration` | **7 / 7 pass**, 84.56 s (tests 83.49 s) |
| End-to-end | `npm run test:e2e` | **6 / 6 pass**, 2.9 min (fresh `data/e2e.db`) |
| Load test | `npm run loadtest -- --clients 50 --waves 2` | 0 errors in 100 matches with 50 concurrent sockets (see below) |
| Browser auto-play (normal speed) | `scripts/qa-play.ts` | Full normal-speed match finished in 12 min 3 s with 0 page/console errors |
| Browser auto-play (fast) | `scripts/qa-play.ts` | Finished with 0 errors; stage capture at 1440, 390 and 320 finished with 0 errors |

The last typecheck, unit run, build and integration run were executed on the final source.
E2E ran on the final build with a fresh `data/e2e.db` (all 6 tests in one run, no retries).

## Unit tests (65)

| File | Tests | Covers |
|------|-------|--------|
| `tests/unit/engine.test.ts` | 59 | Greed, Betrayal, Democracy (incl. runoff and no-shield cases), **The Traitor** (role visibility, 3-vote rule, traitor's own vote not counted, cap at pool), **The Sacrifice** (single volunteer + mint, nobody volunteers + burn, random among several, round 7 cut to 4), **The Auction** (three powers, only winners pay, malformed bids, per-power tie, sealed rebid, random fallback, unsold tied power, Spy privacy, Double Vote token), Final Judgment (incl. Double Vote weight ×2), Ultimate Betrayal, **Secret objectives** (2 copies each, secret wards, Loyalist, Manipulator, Billionaire, Protector shield and one-use rule, Protector via final-two ward, Double Agent, house-minted bonuses), results, ledger conservation, views, personalities, XP, achievements |
| `tests/unit/bots.test.ts` | 5 | Bot choices for every persona and phase (now incl. traitor vote, sacrifice and object-shaped auction bids), no access to hidden information, chat selection |
| `tests/unit/simulation.test.ts` | 1 | 10,000 seeded full matches with the extended invariant and new-round checks |

Test helpers added: `noShields(eng)` in `tests/unit/helpers.ts` neutralises Protector shields for
tests that assert exact eliminations. Secret-objective tests force objectives by setting
`player.objective` / `player.ward` on the engine state.

### 10,000-match simulation

Command: `npm run test:unit` (test `runs 10,000 seeded matches and satisfies every invariant`).
Result: pass in 17,450 ms. Output:

```
[simulation] matches=10000 elapsedMs=17450 ticks=378899
outcomes={"split/split":3400,"steal/split":2424,"split/steal":2412,"steal/steal":1764,"none":0}
runoffs=9264 rebids=0
eliminatedByRound={"3":20000,"5":20000,"6":8272,"7":11728,"9":20000}
avgWinnerSecured=612820 totalBurned=1731266730 avgSecuredTotal=1033673
bonusTotal=1865060000 mintedTotal=3933060000
objectives={"protector":{"dealt":20000,"done":10823},"manipulator":{"dealt":20000,"done":9209},
"loyalist":{"dealt":20000,"done":10433},"double_agent":{"dealt":20000,"done":1507},
"billionaire":{"dealt":20000,"done":450}}
```

Checks asserted for every match:

- The match terminates in `results`; a repeated `tick` changes nothing (single settlement).
- Exactly 2 finalists, 8 eliminations, 10 result rows. Eliminations: round 3 = 2, round 5 = 2,
  round 6 = 0 or 1, round 7 = 1 if round 6 removed a volunteer else 2 (table always cut to 4),
  round 9 = 2, and no eliminations in other rounds.
- Eliminated players have no final decision and no immunity.
- All balances are non-negative integers.
- After settlement the pool is 0 and
  `secured sum + bonus sum + burned = 1,000,000 + minted` (`minted = results.minted = eng.minted`).
- `checkInvariant()` is true; ranks are 1..10 in descending secured order (bonus does not change
  rank); rank 1 has the highest secured amount; the winner is a finalist.
- Every player has one of the five objectives; `bonus = objective.reward` when achieved, else 0;
  total dealt cards = 2 per type per match (20,000 per type over the run).
- Every Betrayal reveal has 5 valid pairs (no duplicate or self pairs).
- Every player has a personality title and sentence, `betrayalsSucceeded <= betrayals`.

Simulation figures (not asserted, for information): all four final outcomes occurred;
`eliminatedByRound` shows 8,272 Sacrifice eliminations (41.4% of matches had a volunteer);
randomly played seats completed their secret objective 32.4% of the time (Loyalist 10,433,
Protector 10,823, Manipulator 9,209, Double Agent 1,507, Billionaire 450 of 20,000 each);
objective bonuses averaged $186,506 per match; average secured per match was $1,033,673 and
average burned per match was $173,127. `rebids=0` in random simulation because random bids across
three powers almost never tie; the sealed rebid is covered by dedicated unit tests.

## Integration tests (7)

Real server from `buildServer()` on a random port with in-memory SQLite, fast timers, 400 ms
quick-fill wait, 600 ms disconnect grace and 5 s lobby grace. Clients are `socket.io-client`
connections. Result: **7 / 7 pass** in 83.49 s.

Updates for the new rules: every conservation check now asserts
`secured + bonus + burned - minted === 1,000,000` (helper `totalPaidOut`), and the disconnect-test
action map uses the new input kinds (sacrifice `stay`, auction/rebid `{power, amount}`).

| Test | Key checks |
|------|------------|
| REST API and guest identity | `/api/health`, `/api/stats`, `/api/characters` (16), guest auth and token, 401 on `/api/me` without a token, profile restore with the same token, register, duplicate register rejected, login, bad password 401, empty leaderboard note |
| Private rooms, lobby controls and host migration | 6-character code, invite URL, join by code (case-insensitive), bad code rejected, `host_only` on start/settings/kick for non-hosts, start without bots returns `need_ten_humans`, kick and rejoin block (`kicked`), host disconnect moves host to the next connected player, reconnect restores the seat and the host does not change, leave removes the empty room |
| Spectator mode, chat isolation and private information | Unrevealed choices are absent from state, spectator joins an ongoing match by code, spectator sees 10 players and `you: null`, spectator actions are rejected, spectator chat stays in the spectator channel, pair chat is visible only to the pair, results appear for the spectator |
| Full private match with humans + bots, persistence and rematch | Complete match over the network with auto-players, results with objectives and extended conservation, database rows (match with `minted`, players with bonus/objective, rounds, ledger rows all positive integers), participant stats, `ranked = 0` for private, rematch returns the room to the lobby |
| Disconnect, caretaker bot and reconnection | Disconnected seat is marked offline; a caretaker bot plays the seat after the grace period; reconnecting with the token restores the player's own view and the match finishes |
| Quick Play and concurrent practice | Quick Play auto-starts with bots after the short wait, 1 human + 9 bots, an independent practice match runs at the same time, separate match IDs, extended conservation in both, `ranked = false` below 5 humans, practice does not change ranked stats or leaderboards |
| Competitive leaderboards (5+ humans) | Five humans are matched into one Quick Play match (5 humans + 5 bots); the match is `ranked = true`; ranked stats increase; daily, weekly and all-time earnings boards list exactly the human earners with correct values and sequential ranks; `single`, `betrayals`, `cooperative` and `finalist_rate` boards respond with valid rows |

## End-to-end tests (6)

Command: `npm run build && npm run test:e2e`. Playwright Chromium (headless shell), 1440x900,
1 worker. Playwright starts `scripts/e2e-server.ts` on `127.0.0.1:8790` with
`FAST_MATCHES=true`, a fresh `data/e2e.db`, 700 ms quick fill, 1.5 s disconnect grace and 700 ms
lobby grace. Result: **6 / 6 pass** in 2.9 minutes, no retries.

| # | Test | Time | What it checks |
|---|------|------|----------------|
| 1 | practice: full match against nine CPU players, results, share cards and play again | 32.1 s | Plays all rounds through the real UI (greed, betrayal, democracy vote, traitor vote with role/notes, sacrifice STAY/VOLUNTEER, auction power picker, final judgment, final decision), reaches Results with objectives section, checks all three share-card canvases (1080x1920, 1080x1080, 1200x630) and painted pixels, checks the download file name, clicks Play Again |
| 2 | private room: friend joins by invite link, bots fill, full match, then rematch returns to lobby | 33.8 s | Host creates a room, a second browser context opens `/r/CODE`, both appear in the lobby (10 seat slots), host starts, match finishes for both, host clicks Rematch, both return to the lobby |
| 3 | quick play: two humans matchmake into one public match with eight CPU players | 33.9 s | Two browser contexts press Quick Play, land in one match with 8 bots, both see results; the match is not ranked with 2 humans |
| 4 | disconnect + reconnect: a dropped player is covered by the caretaker and sees results on return | 33.8 s | Guest closes the page; the match continues; the guest opens the app again with the same stored token and sees the finished results |
| 5 | ten simulated human clients complete a private match (split + split final) | 18.3 s | 10 Socket.IO human clients; nobody volunteers in round 6 (all STAY, $100,000 burn); all four finalists bid $1,000 on Immunity → sealed rebid → random winner; both finalists split. Structural checks: humanCount 10, botCount 0, finalists 2, split/split, `finalOutcome.burned = 0`, `results.burned = 100,000`, every player has an objective with `bonus = reward` when achieved, `minted = bonus sum`, conservation `secured + bonus + burned = 1,000,000 + minted`, eliminations 2 each in rounds 3, 5, 7, 9 and none in round 6 |
| 6 | final showdown where both finalists steal burns the remaining prize (10 human clients) | 18.3 s | 10 Socket.IO human clients; both finalists steal; `finalOutcome.burned = finalOutcome.poolBefore`; `results.burned = poolBefore + 100,000`; `minted = bonus sum`; conservation; timeline contains the burn and the secret-objective summary |

Tests 5 and 6 use Socket.IO clients instead of ten browser windows. Tests 1 to 4 drive the real
browser UI. Because a Protector shield or the Traitor roll can change identities, tests 5 and 6
assert structural invariants (conservation, eliminations per round, final outcome and burn)
instead of fixed player names or exact balances.

## Browser auto-play and visual QA

Tool: `scripts/qa-play.ts` (a Playwright player that reads the screen state and clicks the real
round controls, chat, share studio and more).

| Run | Viewport | Timers | Result |
|-----|----------|--------|--------|
| Fast run (`v3-*` set, one attempt) | 1440x900 | fast | Finished, 0 page/console errors. Captured 9 reveals, finale, results and the three share cards. |
| Full run (`v3-*` set, `normal`) | 1440x900 | normal | Finished in 12 min 3 s, 0 page/console errors. Captured round 1-3 stages, all 9 reveals (incl. Traitor failed, Sacrifice nobody volunteered, three-power Auction, Finalists), 3 finale frames, results and the three share cards. The QA player (who chose STEAL in round 2) was eliminated and watched the rest as a spectator. Results title: "JUNO WON THE VAULT"; QA title: "Public Enemy". |
| Stage capture (temporary Playwright helper, deleted after use) | 1440x900, 390x844, 320x568 | fast | Played several fast matches per viewport until every decision stage appeared (traitor vote, sacrifice, auction, final judgment vote, final decision). 0 page/console errors. |

Visual checks (`docs/screenshots/`):

- Home at 9 viewports (1920x1080, 1440x900, 1366x768, 1024x768, 430x932, 390x844, 375x812,
  360x800, 320x568). Screen unchanged in this update; files kept. No horizontal overflow was
  measured in the earlier pass (`scripts/find-overflow.ts`).
- Lobby at 1440x900 and 390x844; modals (How to play with the new rules and secret objectives,
  Leaderboard daily/all-time, Settings, Account) at 1440 and 390 - re-captured on this build.
- Mobile game room at 390, 360 and 320 wide (greed, locked, chat drawer at 360 and 320 only).
- New stage panels: desktop (`v3-stage-*`, `v3-round-*`) and mobile 390/320 (`v3-m390-stage-*`,
  `v3-m320-stage-*`) for greed, betrayal, democracy vote, traitor vote (role note for the Traitor),
  sacrifice (STAY/VOLUNTEER), auction (three-power picker), final judgment vote, final decision.
- Intel bar: collapsed chip on every stage and the expanded panel (`v3-intel-objective.png`,
  `v3-m390-intel-objective.png`, `v3-m320-intel-objective.png`).
- Normal-speed match (`v3-*`): `v3-round-greed`, `v3-round-greed-locked`, `v3-round-betrayal`,
  `v3-round-democracy-vote`, `v3-reveal-1` ... `v3-reveal-9`, `v3-finale-pulse`, `v3-finale-flip`,
  `v3-finale-outcome`, `v3-results`, `v3-results-full`, `v3-card-story/square/landscape`.
- Secret objectives revealed: `v3-objectives.png`, `v3-m390-objectives.png`,
  `v3-m320-objectives.png`, plus the full results pages (`v3-m390-results-full.png`,
  `v3-m320-results-full.png`).
- Old `v2-*` screenshots (removed rounds) were deleted.

Visual review of the inspected new screens (desktop auction stage, expanded intel bar, traitor
vote, sacrifice stage, auction reveal, finalists reveal, results with objectives, 320px auction
reveal) found no clipped text or overlapping panels, and the 320px stage screenshots show the
three power cards stacked in one column. An automated horizontal-overflow scan was **not** run on
the new stage panels at 320px; that check is visual only.

## Load test

Tool: `scripts/load-test.ts`. In-process server, `:memory:` database, loopback sockets,
`FAST_MATCHES=true`, no analytics. Each client plays a full match with bot decisions for the new
rule set.

| Metric | 50 clients x 2 waves |
|--------|----------------------|
| Matches completed | 100 |
| Human actions | 764 |
| Actions per second | 13.9 |
| Errors | 0 |
| Connect time p50 / p95 | 79 / 155 ms |
| Action round trip p50 / p95 / p99 / max | 4 / 9 / 11 / 20 ms |
| Match duration p50 / p95 | 26.4 / 27.6 s |
| RSS before / after | 73 / 102 MB |
| JS heap before / after | 18 / 28 MB |
| Wave wall time | 27.8 s, 27.2 s |

Interpretation: 50 simultaneous matches (50 humans + 450 bots, 500 seats) ran on one process
with sub-10 ms p95 action round trips and about 102 MB RSS. This measures server logic and
fan-out on one machine, not network bandwidth, multiple instances or a shared database.

## Not tested

- Docker image build, `docker compose up` and the GitHub Actions workflow.
- A playtest with real people.
- Real phones, iOS Safari, Android Chrome and Firefox.
- Screen reader and automated accessibility audit.
- TLS, reverse proxy, WebSocket upgrade through a proxy and real internet latency.
- Code coverage percentage was not measured.
- Automated overflow measurement on the new stage/intel panels at 320px (inspected visually only).

See `docs/KNOWN_ISSUES.md` for details and next steps.

## Reproduce

```bash
npm install
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
npx playwright install chromium   # once
npm run test:e2e
npm run loadtest -- --clients 50 --waves 2
```
