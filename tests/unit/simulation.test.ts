import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/engine/rng';
import { runRandomMatch, makeEngine, DURATIONS_FAST } from './helpers';
import { STARTING_POOL } from '../../src/engine/types';

// 10,000 accelerated full-match simulations with seeded random inputs.
// Verifies termination, exactly two finalists, conservation, no negative balances,
// no eliminated decision makers, valid pairings, no deadlocks and a single settlement.
describe('Accelerated game-engine simulations', () => {
  it('runs 10,000 seeded matches and satisfies every invariant', () => {
    const MATCHES = 10_000;
    const outcomes: Record<string, number> = { 'split/split': 0, 'steal/split': 0, 'split/steal': 0, 'steal/steal': 0, none: 0 };
    let runoffs = 0, rebids = 0, totalTicks = 0;
    let consumedPool = 0, burnedTotal = 0, winnerSecuredTotal = 0, bonusTotal = 0, mintedTotal = 0;
    const eliminatedRoundCounts: Record<number, number> = {};
    const objectiveStats: Record<string, { dealt: number; done: number }> = {};

    const started = Date.now();
    for (let m = 0; m < MATCHES; m++) {
      const seed = (m + 1) * 2654435761 % 4294967296;
      const rng = new Rng(seed ^ 0x9e3779b9);
      const eng = makeEngine({ seed, id: `sim-${m}`, durations: DURATIONS_FAST });
      const stats = runRandomMatch(eng, rng, 0.15);
      totalTicks += stats.ticks;
      if (stats.hadRunoff) runoffs++;
      if (stats.hadRebid) rebids++;
      outcomes[stats.finalOutcome ?? 'none']++;

      const results = eng.results!;
      // termination and single settlement
      expect(results).toBeTruthy();
      expect(eng.step).toBe('results');
      expect(eng.tick(eng.now + 1_000_000)).toBe(false);
      expect(eng.results).toBe(results);
      // exactly two finalists and exactly eight eliminations
      expect(results.finalists.length).toBe(2);
      expect(eng.players.filter((p) => p.finalist).length).toBe(2);
      expect(eng.players.filter((p) => p.eliminated).length).toBe(8);
      expect(results.players.length).toBe(10);
      // eliminations: round 3 = 2, round 5 = 2, round 6 = 0 or 1, round 7 fills to 4, round 9 = 2
      const byRound: Record<number, number> = {};
      for (const p of eng.players) {
        if (p.eliminated) {
          byRound[p.eliminatedRound!] = (byRound[p.eliminatedRound!] || 0) + 1;
          eliminatedRoundCounts[p.eliminatedRound!] = (eliminatedRoundCounts[p.eliminatedRound!] || 0) + 1;
        } else {
          expect(p.finalist).toBe(true);
        }
      }
      expect(byRound[3]).toBe(2);
      expect(byRound[5]).toBe(2);
      expect(byRound[6] ?? 0).toBeLessThanOrEqual(1);
      expect(byRound[7]).toBe((byRound[6] ?? 0) === 1 ? 1 : 2);
      expect(byRound[9]).toBe(2);
      for (const key of Object.keys(byRound)) expect([3, 5, 6, 7, 9]).toContain(Number(key));
      // eliminated players never have final decisions or immunity
      for (const p of eng.players) {
        if (p.eliminated) {
          expect(p.finalDecision).toBeNull();
          expect(p.immunity).toBe(false);
        }
        expect(p.secured).toBeGreaterThanOrEqual(0);
        expect(Number.isInteger(p.secured)).toBe(true);
      }
      // conservation: STARTING_POOL + minted = pool + burned + sum(secured) + sum(bonus)
      const securedSum = eng.players.reduce((s, p) => s + p.secured, 0);
      const bonusSum = results.players.reduce((s, p) => s + p.bonus, 0);
      expect(eng.pool).toBe(0);
      expect(securedSum + bonusSum + eng.burned).toBe(STARTING_POOL + eng.minted);
      expect(eng.burned).toBeGreaterThanOrEqual(0);
      expect(eng.checkInvariant()).toBe(true);
      // results consistency
      expect(results.burned).toBe(eng.burned);
      expect(results.minted).toBe(eng.minted);
      expect(results.players.reduce((s, p) => s + p.secured, 0)).toBe(securedSum);
      // secret objectives: every player has one, bonus matches achievement
      for (const p of results.players) {
        const o = p.objective;
        const st = (objectiveStats[o.key] ||= { dealt: 0, done: 0 });
        st.dealt++;
        if (o.achieved) {
          st.done++;
          expect(p.bonus).toBe(o.reward);
        } else {
          expect(p.bonus).toBe(0);
        }
        expect(p.bonus).toBeGreaterThanOrEqual(0);
      }
      const ranks = results.players.map((p) => p.rank).sort((a, b) => a - b);
      expect(ranks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      for (let i = 1; i < results.players.length; i++) {
        expect(results.players[i - 1].secured).toBeGreaterThanOrEqual(results.players[i].secured);
      }
      const winner = results.players.find((p) => p.id === results.winnerId)!;
      expect(winner.finalist).toBe(true);
      expect(results.players[0].rank).toBe(1);
      expect(results.players[0].secured).toBe(Math.max(...results.players.map((p) => p.secured)));
      // pairings were valid in every Betrayal reveal (round 2: 10 players, 5 pairs)
      for (const rec of eng.history) {
        const r = rec.reveal;
        if (r.kind === 'betrayal') {
          expect(r.pairs.length).toBe(5);
          const seen = new Set<string>();
          for (const p of r.pairs) {
            expect(p.a).not.toBe(p.b);
            expect(seen.has(p.a)).toBe(false);
            expect(seen.has(p.b)).toBe(false);
            seen.add(p.a); seen.add(p.b);
          }
          expect(seen.size).toBe(10);
        }
      }
      // every player's recorded stats are non-negative integers
      for (const p of results.players) {
        expect(p.betrayals).toBeGreaterThanOrEqual(0);
        expect(p.betrayalsSucceeded).toBeLessThanOrEqual(p.betrayals);
        expect(p.secured).toBeGreaterThanOrEqual(0);
        expect(p.personality.title.length).toBeGreaterThan(0);
        expect(p.personality.sentence.length).toBeGreaterThan(0);
      }
      consumedPool += securedSum;
      burnedTotal += eng.burned;
      bonusTotal += bonusSum;
      mintedTotal += results.minted;
      winnerSecuredTotal += winner.secured;
      if (m === 0) expect(stats.finalists).toBe(2);
    }
    const elapsed = Date.now() - started;
    // Aggregate data used in docs/TEST_REPORT.md (not asserted to avoid flakiness).
    console.log(`[simulation] matches=${MATCHES} elapsedMs=${elapsed} ticks=${totalTicks} outcomes=${JSON.stringify(outcomes)} runoffs=${runoffs} rebids=${rebids} eliminatedByRound=${JSON.stringify(eliminatedRoundCounts)} avgWinnerSecured=${Math.round(winnerSecuredTotal / MATCHES)} totalBurned=${burnedTotal} avgSecuredTotal=${Math.round(consumedPool / MATCHES)} bonusTotal=${bonusTotal} mintedTotal=${mintedTotal} objectives=${JSON.stringify(objectiveStats)}`);
    expect(Object.values(objectiveStats).reduce((s, o) => s + o.dealt, 0)).toBe(MATCHES * 10);
    expect(totalTicks).toBeGreaterThan(MATCHES * 20);
    expect(Object.values(outcomes).reduce((a, b) => a + b, 0)).toBe(MATCHES);
  }, 180000);
});
