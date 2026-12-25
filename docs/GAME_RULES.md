# TRUST NOBODY — Game Rules

All money is fictional in-game currency. No purchases, no withdrawals, no real-money gambling.
10 players start with a **$1,000,000** prize pool and **$0** secured balance each. Minimum 1 human; CPU players fill empty seats.

## Economy invariants

- Every amount is an integer number of dollars.
- `Starting prize ($1,000,000) + Minted currency = Remaining pool + Secured balances + Bonuses + Burned currency`, at every moment.
- Money enters the game from exactly two sources:
  - the **Sacrifice grant**: +$250,000 into the prize pool when a player volunteers to leave (Round 6);
  - **secret objective bonuses**: paid by the house into a player's bonus balance at the results screen.
- Objective bonuses never touch the prize pool. They do not change the final prize.
- Money moved to a secured balance is kept even if the player is eliminated.
- Ranking uses **secured money only**. Bonuses are shown separately and never change rank.
- Eliminated players cannot win the remaining pool and cannot act again. They become spectators.
- Only awarded money leaves the pool. Rounding remainders stay in the pool.
- The server is authoritative. The engine appends every movement to a transaction ledger and asserts the invariant after every phase.

## Secret objectives

At the start of every match each player receives one hidden objective. The deck has five types, two copies each (10 cards). Objectives never change the rules, payouts or the prize pool.

| Objective | Copies | Bonus | How to complete it |
|-----------|--------|-------|--------------------|
| The Loyalist | 2 | $50,000 | Never choose STEAL (Betrayal round and the Ultimate Betrayal). |
| The Manipulator | 2 | $60,000 | In one Democracy vote, three other players also vote for one of your two targets (that target gets at least 4 votes including yours). |
| The Billionaire | 2 | $80,000 | Hold **$150,000** or more in secured money when the finale begins (start of Round 10). |
| The Protector | 2 | $60,000 | Protect your secret ward. See below. |
| The Double Agent | 2 | $70,000 | Share with a partner in Betrayal (both chose SHARE), then later vote for that same partner in a Democracy vote, Final Judgment vote or runoff in which the partner is eliminated. |

**Protector.** Each Protector is assigned a secret ward: another player (the two Protectors get different wards when possible). The first time the ward would be eliminated in a Democracy round while the shield is unused, the Protector is alive and the Protector is not eliminated in that same round, the shield triggers:

- the ward stays in the game;
- the next most-voted active player (random among ties; not already eliminated or saved this round) is eliminated instead;
- the shield is spent and the Protector's objective is complete;
- the reveal and timeline show that a secret Protector shield fired.

The Protector also completes the objective if the ward reaches the final two. If the ward is eliminated before the shield can fire and never reaches the final two, the objective fails.

**Visibility.** Each player always sees their own objective (and the Protector sees their ward). Nothing about other players' objectives is sent to the client. The Spy power (Round 8) privately reveals one other player's objective to its owner. All objectives are revealed on the results screen with DONE/MISSED and the bonus paid.

**Tuning note.** The pitch named $300,000 for The Billionaire. Before the finale the maximum possible secured balance is exactly $300,000 (Greed $100,000 + Betrayal $50,000 + Traitor $150,000), so the live target is **$150,000** to keep it hard but reachable.

## Match structure (10 rounds)

| # | Round | Players | Timer (normal) | Timeout default |
|---|-------|---------|----------------|-----------------|
| 1 | Greed | 10 | 25s | $0 |
| 2 | Betrayal | 10 | 20s | SHARE |
| 3 | Democracy (10 → 8) | 10 | 35s debate + 15s vote | abstain |
| 4 | The Traitor | 8 | 35s debate + 15s vote | abstain |
| 5 | Democracy (8 → 6) | 8 | 35s + 15s | abstain |
| 6 | The Sacrifice | 6 | 35s debate + 20s choice | STAY |
| 7 | Democracy (cut to 4) | 6 or 5 | 35s + 15s | abstain |
| 8 | The Auction | 4 | 25s (+10s sealed rebid) | Immunity, $0 |
| 9 | Final Judgment | 4 | 15s | abstain |
| 10 | The Ultimate Betrayal | 2 | 45s negotiate + 20s decide | SPLIT |

Every round: animated intro, short brief, clear payout line, server deadline, decision + confirmation, waiting state, dramatic reveal, updated balances, automatic transition. A round closes early when every active player has locked a decision.

### Round 1 — Greed (10 players)
Each player secretly picks `$0`, `$10,000`, `$25,000`, `$50,000` or `$100,000`.
- Sum ≤ **$300,000**: everyone receives their pick; the sum leaves the pool.
- Sum > $300,000: nobody receives anything; the pool is unchanged.

### Round 2 — Betrayal (10 players, 5 random pairs)
Each pair plays for **$50,000** from the pool.

| Pair result | Outcome |
|-------------|---------|
| SHARE + SHARE | Each gets $25,000 |
| STEAL + SHARE | Stealer gets $50,000, sharer gets $0 |
| SHARE + STEAL | Stealer gets $50,000, sharer gets $0 |
| STEAL + STEAL | Both get $0; the $50,000 stays in the pool |

### Democracy rounds (Rounds 3, 5 and 7)
1. Public discussion (35s). 2. Voting (15s): each active player votes for **two distinct other active players**. 3. Reveal. 4. The most-voted players are eliminated:
   - Round 3 (10 players): **2** eliminated.
   - Round 5 (8 players): **2** eliminated.
   - Round 7: the table is always cut to **4** players — **2** eliminated with 6 players, **1** eliminated with 5 players (after a Sacrifice volunteer).

Tie rules (deterministic, server-controlled):
- Ties at the elimination boundary trigger a short **runoff** (10s) among the tied candidates. Active players vote for one tied candidate other than themselves.
- If the runoff is still tied, the server draws at random (seeded, logged) among the remaining tied candidates.
- If nobody votes (all abstain), all active players are tied; the runoff then random draw resolves it by the same rules.

Protector shields are applied after the vote (or runoff) produces the elimination list. A saved ward is replaced by the next most-voted candidate, so the number of eliminations stays the same. Eliminated players keep their secured balance and become spectators.

### Round 4 — The Traitor (8 players)
- At round start the server picks **one random active player** as the Traitor (seeded RNG). Only the Traitor sees the role and the secret mission.
- Public discussion (35s), then every active player votes for **one other active player** (15s, timeout = abstain). Nobody is eliminated in this round.
- The Traitor wins if **three or more votes from players other than the Traitor** land on the same innocent player. The Traitor's own vote never counts toward the accusation.
- On success the Traitor takes `min($150,000, remaining pool)` from the prize pool into their secured balance. Otherwise nothing is paid.
- The reveal shows the Traitor, every ballot, the accused innocent player and the vote count. `votesReceived` is not changed (this is not an elimination vote).

### Round 6 — The Sacrifice (6 players)
- Public negotiation (35s), then each active player secretly chooses **STAY** or **VOLUNTEER** (20s). Timeout = STAY.
- **At least one volunteer**: the server picks one volunteer at random to leave the game. That player is eliminated, keeps their secured money and becomes a spectator. **$250,000 is minted into the prize pool.**
- **No volunteers**: **$100,000** (or the whole pool, if smaller) is burned from the prize pool.
- The reveal lists all volunteers, the chosen player and whether random selection was used.

### Round 8 — The Auction (4 players, three powers)
- Secret sealed bids: each active player bids on **one power** with an integer amount from `$0` to their secured balance. Timeout = $0.
- Each power is awarded separately to its **highest positive bidder**. Losing bidders pay nothing.
- A winner pays their winning bid from secured back into the prize pool.
- Ties per power → short sealed **rebid** (10s) among the tied players only. They must bid again on the same power, from $0 to their secured balance. If the rebid is still tied, the server draws at random among the top bidders. If all tied bidders rebid $0, that power is not sold.
- **Immunity**: goes straight to the final two (Round 9).
- **Spy**: privately reveals one other active player's secret objective. The target is chosen at random by the server when the auction resolves and is shown only to the Spy owner.
- **Double Vote**: the owner's next elimination vote counts **twice** in Final Judgment voting and its runoff. It has no effect in Democracy or The Traitor.
- A player bids on one power only, so each player can win at most one power. Powers that get no positive bid stay unsold.
- The reveal shows all bids, the winner and winning bid for each of the three powers, and the rebid details.

### Round 9 — Final Judgment (4 players, 2 qualify)
- **With immunity**: the immune player qualifies automatically. All four active players vote for one eligible player among the other three (the immune voter picks among the three; the others cannot vote for themselves or for the immune player). The highest vote total joins the immune player.
- **No immunity**: every active player votes for one other active player. The two players with the most votes qualify.
- A Double Vote token held by a voter adds one extra vote (weight 2) to their pick. Votes for the immune player are rejected.
- Ties at the qualification boundary → runoff (10s) among tied candidates (weights apply again) → random draw if still tied.

### Round 10 — The Ultimate Betrayal (2 finalists)
The whole remaining pool is at stake. SPLIT/STEAL requires a two-step confirmation.

| Final result | Outcome |
|--------------|---------|
| SPLIT + SPLIT | Each gets half. If the pool is odd, the single extra dollar goes to the finalist with the lower secured balance (random if equal). |
| STEAL + SPLIT / SPLIT + STEAL | The stealer gets the entire remaining pool. |
| STEAL + STEAL | Both get $0; the entire remaining pool is recorded as **burned currency**. |

Secured balances are never at risk. The reveal is a ~5 second cinematic sequence (pulsing cards, flip, payout, outcome).

## Results
- Ranking by total secured earnings after final settlement. Bonuses do not change rank. Finalists and their final outcome are reported separately.
- Secret objectives are revealed: each player's objective, DONE/MISSED, bonus paid and (for the Protector) the assigned ward. Bonuses are added to the player's bonus total (`bonus`), and the match total `minted` = Sacrifice grants + objective bonuses.
- Deterministic, behaviour-based personality titles (12 possible): Master Manipulator, The Innocent, Silent Strategist, Ruthless Betrayer, The Survivor, The Diplomat, The Opportunist, The Loyalist, The Mastermind, Public Enemy, The Unlucky One, The Millionaire. The sentence uses real match data only.
- Timeline entries come from the engine and reveal data, including the Traitor, the Sacrifice, Protector saves, the Auction winners and the secret objective summary.

## Modes
- **Quick Play**: public matchmaking queue. Waits `QUICK_FILL_WAIT_MS` (default 6s) for humans, then CPU players fill to 10 and the match starts. **Ranked** (competitive leaderboards) only when ≥ 5 humans are in the match.
- **Private room**: 6-character code + invite link `/r/CODE`. Host toggles bots and round durations, kicks players in the lobby, can start with bots when fewer than 10 humans; with bots off it needs 10 humans. Host transfers to another connected player when the host leaves. Never ranked.
- **Practice**: 1 human + 9 CPU players, immediate start, never ranked.
- **Spectator**: watch live matches (public decisions and reveals only), separate spectator chat; eliminated players keep watching and can still see their own objective in the intel bar.

## Bots
10 personas (Loyal, Aggressive, Manipulative, Greedy, Cautious, Revenge, Random, Strategic, Diplomatic, Opportunistic) with memory of public events (betrayals, partnerships, promises, votes), private decisions only from their own view, contextual preset chat with anti-spam delays. Bots only see their own objective and (as Traitor) the traitor role. In The Traitor a bot Traitor pushes votes toward the richest innocent player. Bots bid on the power that fits their persona (for example, Manipulative bots prefer Spy). Bots are always labelled CPU.

## Chat
Public table chat, private pair chat (Betrayal pairs and the two finalists in the Ultimate Betrayal), spectator-only chat, 10 quick messages, typing indicator, mute, report, profanity filter, rate limit (6 messages / 12s, minimum gap), 140-character limit. Traitor and Sacrifice discussions use public table chat; choices stay secret until the reveal. Private channels never leak to other recipients.

## Progression (cosmetic only)
XP and levels from matches; cosmetic colour unlocks by level; 10 achievements: First Betrayal, Never Tell a Lie, Million Dollar Decision, Survive Three Votes, Everyone Hates Me, Perfect Cooperation, Trust Issues, Double Crossed, Final Survivor, Master Negotiator.
