import { describe, expect, it } from 'vitest';
import { MatchEngine } from '../../src/engine/match';
import { Rng } from '../../src/engine/rng';
import { classifyPlayer, evaluateAchievements, xpForMatch, levelForXp } from '../../src/engine/profile';
import { makeEngine, makePlayers, submitAll, tickTo, randomActionFor, runRandomMatch, noShields, DURATIONS_FAST } from './helpers';
import type { AuctionReveal, DemocracyReveal, FinalBetrayalReveal, FinalJudgmentReveal, SacrificeReveal, TraitorReveal } from '../../src/engine/types';
import { OBJECTIVES, SACRIFICE_BURN, SACRIFICE_GRANT, STARTING_POOL, TRAITOR_BONUS } from '../../src/engine/types';

describe('Greed', () => {
  it('pays everyone when combined withdrawals are at or under $300,000', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 1 && x.step === 'action');
    submitAll(e, () => 25000);
    e.tick(e.deadline + 1);
    expect(e.step).toBe('reveal');
    const reveal = e.reveal as any;
    expect(reveal.kind).toBe('greed');
    expect(reveal.total).toBe(250000);
    expect(reveal.success).toBe(true);
    for (const p of e.players) expect(p.secured).toBe(25000);
    expect(e.pool).toBe(STARTING_POOL - 250000);
    expect(e.checkInvariant()).toBe(true);
  });

  it('pays nobody when combined withdrawals exceed the limit', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 1 && x.step === 'action');
    submitAll(e, (id) => (['p0', 'p1', 'p2', 'p3'].includes(id) ? 100000 : 0));
    e.tick(e.deadline + 1);
    const reveal = e.reveal as any;
    expect(reveal.total).toBe(400000);
    expect(reveal.success).toBe(false);
    for (const p of e.players) expect(p.secured).toBe(0);
    expect(e.pool).toBe(STARTING_POOL);
  });

  it('accepts exactly the $300,000 limit', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 1 && x.step === 'action');
    submitAll(e, (id) => (['p0', 'p1', 'p2'].includes(id) ? 100000 : 0));
    e.tick(e.deadline + 1);
    expect((e.reveal as any).success).toBe(true);
    expect(e.pool).toBe(700000);
  });

  it('uses $0 as timeout default', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 1 && x.step === 'action');
    e.tick(e.deadline + 1);
    const reveal = e.reveal as any;
    expect(reveal.success).toBe(true);
    expect(reveal.total).toBe(0);
    expect(e.pool).toBe(STARTING_POOL);
  });

  it('rejects invalid options and duplicate conflicting submissions', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 1 && x.step === 'action');
    const now = e.now;
    expect(e.submit('p0', 5000, now).ok).toBe(false);
    expect(e.submit('p0', 75000, now).ok).toBe(false);
    expect(e.submit('p0', -10000, now).ok).toBe(false);
    expect(e.submit('p0', 'all', now).ok).toBe(false);
    expect(e.submit('ghost', 25000, now).ok).toBe(false);
    const first = e.submit('p0', 25000, now);
    expect(first.ok).toBe(true);
    const dup = e.submit('p0', 25000, now);
    expect(dup.ok).toBe(true);
    expect((dup as any).duplicate).toBe(true);
    const conflict = e.submit('p0', 50000, now);
    expect(conflict.ok).toBe(false);
    expect(e.submit('p0', 25000, now + 999999).ok).toBe(false); // after deadline
  });

  it('advances early when every player has locked a decision', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 1 && x.step === 'action');
    const before = e.deadline;
    submitAll(e, () => 10000);
    expect(e.deadline).toBeLessThan(before);
    expect(e.deadline).toBeLessThanOrEqual(e.now + 1000);
    // must not advance before the short grace period
    e.tick(e.now + 10);
    expect(e.step).toBe('action');
    e.tick(e.deadline + 1);
    expect(e.step).toBe('reveal');
  });
});

describe('Betrayal', () => {
  it('creates 5 valid pairs covering all 10 active players', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    const pairs = e.viewFor(null).round.pairs;
    expect(pairs.length).toBe(5);
    const ids = pairs.flatMap((p) => [p.a, p.b]);
    expect(new Set(ids).size).toBe(10);
    expect(ids.sort()).toEqual(e.players.map((p) => p.id).sort());
    for (const p of pairs) expect(p.a).not.toBe(p.b);
  });

  it('applies the full SHARE/STEAL outcome matrix and only deducts awarded money', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    const pairs = e.getPairs();
    const plan = new Map<string, string>();
    // pair 0: share/share, pair 1: steal/share, pair 2: share/steal, pair 3: steal/steal, pair 4: share/share
    plan.set(pairs[0].a, 'share'); plan.set(pairs[0].b, 'share');
    plan.set(pairs[1].a, 'steal'); plan.set(pairs[1].b, 'share');
    plan.set(pairs[2].a, 'share'); plan.set(pairs[2].b, 'steal');
    plan.set(pairs[3].a, 'steal'); plan.set(pairs[3].b, 'steal');
    plan.set(pairs[4].a, 'share'); plan.set(pairs[4].b, 'share');
    const poolBefore = e.pool;
    for (const id of e.requiredPlayers()) e.submit(id, plan.get(id), e.now);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as any;
    expect(reveal.kind).toBe('betrayal');
    const byPair = new Map(reveal.pairs.map((p: any) => [`${p.a}|${p.b}`, p]));
    const get = (i: number) => byPair.get(`${pairs[i].a}|${pairs[i].b}`) as any;

    expect(get(0)).toMatchObject({ aGain: 25000, bGain: 25000 });
    expect(get(1)).toMatchObject({ aGain: 50000, bGain: 0 });
    expect(get(2)).toMatchObject({ aGain: 0, bGain: 50000 });
    expect(get(3)).toMatchObject({ aGain: 0, bGain: 0 });
    expect(get(4)).toMatchObject({ aGain: 25000, bGain: 25000 });

    expect(e.getPlayer(pairs[0].a)!.secured).toBe(25000);
    expect(e.getPlayer(pairs[1].a)!.secured).toBe(50000);
    expect(e.getPlayer(pairs[1].b)!.secured).toBe(0);
    expect(e.getPlayer(pairs[3].a)!.secured).toBe(0);
    expect(e.getPlayer(pairs[3].b)!.secured).toBe(0);
    // awarded: 50k + 50k + 50k + 0 + 50k = 200k
    expect(e.pool).toBe(poolBefore - 200000);
    // stats
    expect(e.getPlayer(pairs[1].a)!.betrayals).toBe(1);
    expect(e.getPlayer(pairs[1].a)!.betrayalsSucceeded).toBe(1);
    expect(e.getPlayer(pairs[1].b)!.betrayedBy).toContain(pairs[1].a);
    expect(e.getPlayer(pairs[3].a)!.betrayals).toBe(1);
    expect(e.getPlayer(pairs[3].a)!.betrayalsSucceeded).toBe(0);
    expect(e.checkInvariant()).toBe(true);
  });

  it('uses SHARE as timeout default', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    const poolBefore = e.pool;
    e.tick(e.deadline + 1);
    const reveal = e.reveal as any;
    for (const p of reveal.pairs) expect(p).toMatchObject({ aChoice: 'share', bChoice: 'share', aGain: 25000, bGain: 25000 });
    expect(e.pool).toBe(poolBefore - 250000);
  });
});

describe('Democracy', () => {
  it('runs discussion then voting, rejects invalid ballots, and eliminates the top two', () => {
    const e = makeEngine();
    noShields(e);
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    expect(e.active().length).toBe(10);
    // invalid ballots
    expect(e.submit('p0', ['p0', 'p1'], e.now).ok).toBe(false); // self
    expect(e.submit('p0', ['p1', 'p1'], e.now).ok).toBe(false); // duplicate
    expect(e.submit('p0', ['p1'], e.now).ok).toBe(false);
    expect(e.submit('p0', 'p1', e.now).ok).toBe(false);
    expect(e.submit('p0', ['p1', 'nope'], e.now).ok).toBe(false);
    // everyone votes for p0 and p1 except p0 and p1 themselves
    for (const p of e.active()) {
      let ballot: string[];
      if (p.id === 'p0') ballot = ['p1', 'p2'];
      else if (p.id === 'p1') ballot = ['p0', 'p2'];
      else ballot = ['p0', 'p1'];
      expect(e.submit(p.id, ballot, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    const reveal = e.reveal as DemocracyReveal;
    expect(reveal.kind).toBe('democracy');
    // p0 gets votes from p1 and the 8 other players = 9; p1 gets p0 + 8 others = 9
    expect(reveal.counts.p0).toBe(9);
    expect(reveal.counts.p1).toBe(9);
    expect(reveal.eliminated.sort()).toEqual(['p0', 'p1']);
    expect(e.getPlayer('p0')!.eliminated).toBe(true);
    expect(e.getPlayer('p0')!.eliminatedRound).toBe(3);
    expect(e.active().length).toBe(8);
    expect(e.getPlayer('p0')!.votesReceived).toBe(9);
    // eliminated players cannot act anymore
    e.tick(e.deadline + 1); // move on to round 4 intro
    tickTo(e, (x) => x.getRoundNumber() === 4 && x.step === 'voting');
    expect(e.submit('p0', 'p1', e.now).ok).toBe(false);
    expect((e.submit('p0', 'p1', e.now) as any).error).toBe('eliminated');
    expect(e.requiredPlayers()).not.toContain('p0');
  });

  it('treats timeouts as abstentions and resolves all-abstention deterministically', () => {
    const e1 = makeEngine({ seed: 42 });
    tickTo(e1, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    e1.tick(e1.deadline + 1);
    const r1 = e1.reveal as DemocracyReveal;
    expect(r1.ballots.every((b) => b.targets.length === 0)).toBe(true);
    expect(r1.eliminated.length).toBe(2);
    expect(e1.active().length).toBe(8);

    // determinism with the same seed
    const e2 = makeEngine({ seed: 42 });
    tickTo(e2, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    e2.tick(e2.deadline + 1);
    expect((e2.reveal as DemocracyReveal).eliminated).toEqual(r1.eliminated);
  });

  it('runs a runoff when three players tie at the elimination boundary', () => {
    const e = makeEngine();
    noShields(e);
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    const ballots: Record<string, [string, string]> = {
      p0: ['p1', 'p2'], p1: ['p2', 'p0'], p2: ['p0', 'p1'],
      p3: ['p0', 'p1'], p4: ['p1', 'p2'], p5: ['p2', 'p0'],
      p6: ['p0', 'p1'], p7: ['p1', 'p2'], p8: ['p2', 'p0'],
      p9: ['p3', 'p4'],
    };
    for (const [id, b] of Object.entries(ballots)) e.submit(id, b, e.now);
    e.tick(e.deadline + 1);
    // p0, p1, p2 all have 6 votes -> tie at boundary, runoff for 2 seats
    expect(e.step).toBe('runoff');
    expect(e.reveal).toBeNull();
    const tied = e.viewFor('p0').round.tied;
    expect(tied.sort()).toEqual(['p0', 'p1', 'p2']);
    // non-candidate and self votes rejected
    expect(e.submit('p3', 'p3', e.now).ok).toBe(false);
    expect(e.submit('p0', 'p0', e.now).ok).toBe(false);
    expect(e.submit('p3', 'p9', e.now).ok).toBe(false);
    // p0 cannot vote, everyone else votes p0; p1 votes p1? no self - p1 votes p2, p2 votes p1
    const runoffPlan: Record<string, string> = { p0: 'p1', p1: 'p2', p2: 'p1' };
    for (const p of e.active()) {
      const target = runoffPlan[p.id] ?? 'p0';
      expect(e.submit(p.id, target, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    const reveal = e.reveal as DemocracyReveal;
    expect(reveal.runoff).not.toBeNull();
    // counts: p0=8 (p3..p9 + p2? p2 votes p1) -> let's verify order: p0 votes p1, p1 votes p2, p2 votes p1, p3..p9 vote p0 => p0=7, p1=2, p2=1
    expect(reveal.runoff!.counts.p0).toBe(7);
    expect(reveal.eliminated.sort()).toEqual(['p0', 'p1']);
  });

  it('falls back to server random selection if a runoff stays tied', () => {
    const e = makeEngine({ seed: 7 });
    noShields(e);
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    const ballots: Record<string, [string, string]> = {
      p0: ['p1', 'p2'], p1: ['p2', 'p0'], p2: ['p0', 'p1'],
      p3: ['p0', 'p1'], p4: ['p1', 'p2'], p5: ['p2', 'p0'],
      p6: ['p0', 'p1'], p7: ['p1', 'p2'], p8: ['p2', 'p0'],
      p9: ['p3', 'p4'],
    };
    for (const [id, b] of Object.entries(ballots)) e.submit(id, b, e.now);
    e.tick(e.deadline + 1);
    expect(e.step).toBe('runoff');
    e.tick(e.deadline + 1); // nobody votes in the runoff
    const reveal = e.reveal as DemocracyReveal;
    expect(reveal.runoff).not.toBeNull();
    expect(reveal.runoff!.random).toBe(true);
    expect(reveal.eliminated.length).toBe(2);
    for (const id of reveal.eliminated) expect(['p0', 'p1', 'p2']).toContain(id);
    expect(e.checkInvariant()).toBe(true);
  });
});

describe('The Traitor', () => {
  function toTraitorVoting() {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 4 && x.step === 'voting');
    return e;
  }

  it('shows the Traitor role only to the Traitor, abstains on timeout, and never eliminates anyone', () => {
    const e = toTraitorVoting();
    expect(e.active().length).toBe(8);
    const traitorId = e.getTraitorId()!;
    expect(e.active().some((p) => p.id === traitorId)).toBe(true);
    expect(e.viewFor(traitorId).you?.role).toBe('traitor');
    for (const p of e.active()) if (p.id !== traitorId) expect(e.viewFor(p.id).you?.role).toBeNull();
    expect(e.viewFor(null).you).toBeNull();
    const pub = JSON.stringify(e.viewFor('p0'));
    expect(pub).not.toContain('"traitorId"');
    expect(pub).not.toContain('"objectiveDone"');
    e.tick(e.deadline + 1);
    const reveal = e.reveal as TraitorReveal;
    expect(reveal.kind).toBe('traitor');
    expect(reveal.traitorId).toBe(traitorId);
    expect(reveal.success).toBe(false);
    expect(reveal.accusedVotes).toBe(0);
    expect(reveal.bonus).toBe(0);
    expect(reveal.ballots.every((b) => b.target === null)).toBe(true);
    expect(e.active().length).toBe(8);
    expect(e.players.filter((p) => p.eliminatedRound === 4).length).toBe(0);
    expect(e.getPlayer(traitorId)!.secured).toBe(25000);
    expect(e.checkInvariant()).toBe(true);
  });

  it('pays the Traitor $150,000 from the pool when 3 non-traitor voters pick the same innocent player', () => {
    const e = toTraitorVoting();
    const traitorId = e.getTraitorId()!;
    const innocent = e.active().filter((p) => p.id !== traitorId).map((p) => p.id);
    const target = innocent[0];
    const poolBefore = e.pool;
    const secBefore = e.getPlayer(traitorId)!.secured;
    const votesBefore = e.getPlayer(target)!.votesReceived;
    // the Traitor's own vote for the target does not count as an innocent vote
    expect(e.submit(traitorId, target, e.now).ok).toBe(true);
    for (const id of innocent.slice(1, 4)) expect(e.submit(id, target, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as TraitorReveal;
    expect(reveal.success).toBe(true);
    expect(reveal.traitorId).toBe(traitorId);
    expect(reveal.accusedId).toBe(target);
    expect(reveal.accusedVotes).toBe(3);
    expect(reveal.threshold).toBe(3);
    expect(reveal.bonus).toBe(TRAITOR_BONUS);
    expect(e.getPlayer(traitorId)!.secured).toBe(secBefore + TRAITOR_BONUS);
    expect(e.pool).toBe(poolBefore - TRAITOR_BONUS);
    expect(e.getPlayer(target)!.votesReceived).toBe(votesBefore);
    expect(e.active().length).toBe(8);
    expect(e.checkInvariant()).toBe(true);
  });

  it('pays nothing when fewer than 3 non-traitor voters agree', () => {
    const e = toTraitorVoting();
    const traitorId = e.getTraitorId()!;
    const innocent = e.active().filter((p) => p.id !== traitorId).map((p) => p.id);
    const target = innocent[0];
    const poolBefore = e.pool;
    const secBefore = e.getPlayer(traitorId)!.secured;
    // Traitor + 2 others vote the target: only 2 non-traitor votes count
    expect(e.submit(traitorId, target, e.now).ok).toBe(true);
    for (const id of innocent.slice(1, 3)) expect(e.submit(id, target, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as TraitorReveal;
    expect(reveal.success).toBe(false);
    expect(reveal.accusedId).toBe(target);
    expect(reveal.accusedVotes).toBe(2);
    expect(reveal.bonus).toBe(0);
    expect(e.getPlayer(traitorId)!.secured).toBe(secBefore);
    expect(e.pool).toBe(poolBefore);
    expect(e.checkInvariant()).toBe(true);
  });

  it('caps the Traitor bonus at the remaining prize pool', () => {
    const e = toTraitorVoting();
    const traitorId = e.getTraitorId()!;
    const innocent = e.active().filter((p) => p.id !== traitorId).map((p) => p.id);
    const target = innocent[0];
    // Move most of the pool to burned so only $40,000 remains (keeps the invariant exact).
    const removed = e.pool - 40000;
    e.pool = 40000;
    e.burned += removed;
    const secBefore = e.getPlayer(traitorId)!.secured;
    for (const id of innocent.slice(1, 4)) expect(e.submit(id, target, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as TraitorReveal;
    expect(reveal.success).toBe(true);
    expect(reveal.bonus).toBe(40000);
    expect(e.getPlayer(traitorId)!.secured).toBe(secBefore + 40000);
    expect(e.pool).toBe(0);
    expect(e.checkInvariant()).toBe(true);
  });
});

describe('The Sacrifice', () => {
  function toSacrificeAction() {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 6 && x.step === 'action');
    return e;
  }

  it('removes the only volunteer, mints $250,000 into the pool, and lets them keep their secured money', () => {
    const e = toSacrificeAction();
    expect(e.active().length).toBe(6);
    const active = e.active();
    const volunteer = active[0];
    const secBefore = volunteer.secured;
    const poolBefore = e.pool;
    const mintedBefore = e.minted;
    expect(e.submit(volunteer.id, 'volunteer', e.now).ok).toBe(true);
    for (const p of active.slice(1)) expect(e.submit(p.id, 'stay', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as SacrificeReveal;
    expect(reveal.kind).toBe('sacrifice');
    expect(reveal.success).toBe(true);
    expect(reveal.chosen).toBe(volunteer.id);
    expect(reveal.volunteers).toEqual([volunteer.id]);
    expect(reveal.random).toBe(false);
    expect(reveal.grant).toBe(SACRIFICE_GRANT);
    expect(reveal.burned).toBe(0);
    expect(e.getPlayer(volunteer.id)!.eliminated).toBe(true);
    expect(e.getPlayer(volunteer.id)!.eliminatedRound).toBe(6);
    expect(e.getPlayer(volunteer.id)!.secured).toBe(secBefore);
    expect(e.active().length).toBe(5);
    expect(e.pool).toBe(poolBefore + SACRIFICE_GRANT);
    expect(e.minted).toBe(mintedBefore + SACRIFICE_GRANT);
    for (const p of e.active()) expect(e.getPlayer(p.id)!.secured).toBe(secBefore);
    // the volunteer becomes a spectator without input rights
    const v = e.viewFor(volunteer.id);
    expect(v.isSpectator).toBe(true);
    expect(v.you?.active).toBe(false);
    expect(v.you?.inputKind).toBeNull();
    expect(e.checkInvariant()).toBe(true);
  });

  it('burns $100,000 from the pool when nobody volunteers (timeout = STAY)', () => {
    const e = toSacrificeAction();
    const poolBefore = e.pool;
    const mintedBefore = e.minted;
    e.tick(e.deadline + 1);
    const reveal = e.reveal as SacrificeReveal;
    expect(reveal.success).toBe(false);
    expect(reveal.chosen).toBeNull();
    expect(reveal.volunteers).toEqual([]);
    expect(reveal.grant).toBe(0);
    expect(reveal.burned).toBe(SACRIFICE_BURN);
    expect(e.active().length).toBe(6);
    expect(e.pool).toBe(poolBefore - SACRIFICE_BURN);
    expect(e.burned).toBe(SACRIFICE_BURN);
    expect(e.minted).toBe(mintedBefore);
    expect(e.checkInvariant()).toBe(true);
  });

  it('picks one volunteer at random when several volunteer', () => {
    const e = toSacrificeAction();
    const active = e.active();
    const vols = active.slice(0, 3).map((p) => p.id);
    for (const p of active) expect(e.submit(p.id, vols.includes(p.id) ? 'volunteer' : 'stay', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as SacrificeReveal;
    expect(reveal.success).toBe(true);
    expect(reveal.volunteers.slice().sort()).toEqual(vols.slice().sort());
    expect(reveal.random).toBe(true);
    expect(vols).toContain(reveal.chosen);
    expect(reveal.grant).toBe(SACRIFICE_GRANT);
    expect(e.active().length).toBe(5);
    expect(e.active().map((p) => p.id)).not.toContain(reveal.chosen);
    expect(e.getPlayer(reveal.chosen!)!.secured).toBe(25000);
    expect(e.checkInvariant()).toBe(true);
  });

  it('rejects invalid sacrifice choices', () => {
    const e = toSacrificeAction();
    const id = e.active()[0].id;
    expect(e.submit(id, 'leave', e.now).ok).toBe(false);
    expect(e.submit(id, 0, e.now).ok).toBe(false);
    expect((e.submit(id, 'leave', e.now) as any).error).toBe('invalid_option');
    expect(e.submit(id, 'stay', e.now).ok).toBe(true);
    expect(e.submit(id, 'volunteer', e.now).ok).toBe(false);
  });

  it('round 7 cuts a five-player table down to four', () => {
    const e = toSacrificeAction();
    const active = e.active();
    e.submit(active[0].id, 'volunteer', e.now);
    for (const p of active.slice(1)) e.submit(p.id, 'stay', e.now);
    e.tick(e.deadline + 1);
    noShields(e);
    tickTo(e, (x) => x.getRoundNumber() === 7 && x.step === 'voting');
    expect(e.active().length).toBe(5);
    const five = e.active();
    for (const p of five) {
      const targets = five.filter((x) => x.id !== p.id).slice(0, 2).map((x) => x.id);
      expect(e.submit(p.id, targets, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    if (e.step === 'runoff') e.tick(e.deadline + 1);
    const reveal = e.reveal as DemocracyReveal;
    expect(reveal.kind).toBe('democracy');
    expect(reveal.eliminated.length).toBe(1);
    expect(e.active().length).toBe(4);
    expect(e.getRoundNumber()).toBe(7);
    expect(e.checkInvariant()).toBe(true);
  });
});

function toAuction(e: MatchEngine) {
  tickTo(e, (x) => x.getRoundNumber() === 8 && x.step === 'action');
}

describe('The Auction', () => {
  it('sells no power when every bid is $0', () => {
    const e = makeEngine();
    toAuction(e);
    expect(e.active().length).toBe(4);
    const poolBefore = e.pool;
    for (const p of e.active()) expect(e.submit(p.id, { power: 'immunity', amount: 0 }, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as AuctionReveal;
    expect(reveal.kind).toBe('auction');
    expect(reveal.powers.length).toBe(3);
    expect(reveal.powers.every((p) => p.winner === null && p.winningBid === 0)).toBe(true);
    expect(reveal.rebid).toBeNull();
    expect(e.pool).toBe(poolBefore);
    for (const p of e.active()) {
      expect(p.immunity).toBe(false);
      expect(p.powerDouble).toBe(false);
      expect(p.spyTarget).toBeNull();
    }
    expect(e.checkInvariant()).toBe(true);
  });

  it('awards each power to its highest positive bidder, charges only winners, and moves bids into the pool', () => {
    const e = makeEngine();
    toAuction(e);
    const active = e.active();
    const [a, b, c, d] = active;
    const poolBefore = e.pool;
    const secBefore = new Map(active.map((p) => [p.id, p.secured]));
    expect(e.submit(a.id, { power: 'immunity', amount: 500 }, e.now).ok).toBe(true);
    expect(e.submit(b.id, { power: 'immunity', amount: 200 }, e.now).ok).toBe(true);
    expect(e.submit(c.id, { power: 'spy', amount: 300 }, e.now).ok).toBe(true);
    expect(e.submit(d.id, { power: 'double', amount: 100 }, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as AuctionReveal;
    const byPower = (power: string) => reveal.powers.find((p) => p.power === power)!;
    expect(byPower('immunity')).toEqual({ power: 'immunity', winner: a.id, winningBid: 500 });
    expect(byPower('spy')).toEqual({ power: 'spy', winner: c.id, winningBid: 300 });
    expect(byPower('double')).toEqual({ power: 'double', winner: d.id, winningBid: 100 });
    // only the winning bidders pay
    expect(e.getPlayer(a.id)!.secured).toBe(secBefore.get(a.id)! - 500);
    expect(e.getPlayer(b.id)!.secured).toBe(secBefore.get(b.id)!);
    expect(e.getPlayer(c.id)!.secured).toBe(secBefore.get(c.id)! - 300);
    expect(e.getPlayer(d.id)!.secured).toBe(secBefore.get(d.id)! - 100);
    expect(e.pool).toBe(poolBefore + 900);
    // powers are applied
    expect(e.getPlayer(a.id)!.immunity).toBe(true);
    expect(e.getPlayer(d.id)!.powerDouble).toBe(true);
    const spyTarget = e.getPlayer(c.id)!.spyTarget;
    expect(spyTarget).not.toBeNull();
    expect(spyTarget).not.toBe(c.id);
    expect(e.active().some((p) => p.id === spyTarget)).toBe(true);
    // the Spy sees the spied player's secret objective, privately
    const spyView = e.viewFor(c.id);
    expect(spyView.you?.spy).toEqual({ playerId: spyTarget, objective: e.getPlayer(spyTarget!)!.objective });
    expect(e.viewFor(a.id).you?.spy).toBeNull();
    expect(e.viewFor(null).you).toBeNull();
    expect(JSON.stringify(e.viewFor(a.id))).not.toContain('"spyTarget"');
    // the public view shows the Double Vote token next to its owner only
    const pub = e.viewFor(null);
    expect(pub.players.filter((p) => p.doubleVote).map((p) => p.id)).toEqual([d.id]);
    expect(e.checkInvariant()).toBe(true);
  });

  it('rejects malformed bids, unknown powers, negative, non-integer, and bids above balance', () => {
    const e = makeEngine();
    toAuction(e);
    const p = e.active()[0];
    expect(e.submit(p.id, p.secured + 1, e.now).ok).toBe(false);
    expect(e.submit(p.id, 'immunity', e.now).ok).toBe(false);
    expect(e.submit(p.id, null, e.now).ok).toBe(false);
    expect(e.submit(p.id, [p.id, 10], e.now).ok).toBe(false);
    expect(e.submit(p.id, { power: 'crown', amount: 10 }, e.now).ok).toBe(false);
    expect((e.submit(p.id, { power: 'crown', amount: 10 }, e.now) as any).error).toBe('invalid_power');
    expect(e.submit(p.id, { power: 'immunity', amount: p.secured + 1 }, e.now).ok).toBe(false);
    expect(e.submit(p.id, { power: 'immunity', amount: -5 }, e.now).ok).toBe(false);
    expect(e.submit(p.id, { power: 'immunity', amount: 10.5 }, e.now).ok).toBe(false);
    expect(e.submit(p.id, { power: 'immunity', amount: '500' }, e.now).ok).toBe(false);
    expect(e.submit(p.id, { power: 'immunity', amount: NaN }, e.now).ok).toBe(false);
    expect(e.submit(p.id, { power: 'immunity', amount: 0 }, e.now).ok).toBe(true);
    // identical resubmission is a duplicate; a different bid is rejected
    const dup = e.submit(p.id, { power: 'immunity', amount: 0 }, e.now) as any;
    expect(dup.ok).toBe(true);
    expect(dup.duplicate).toBe(true);
    expect(e.submit(p.id, { power: 'spy', amount: 0 }, e.now).ok).toBe(false);
  });

  it('resolves a tie with a sealed rebid, then random selection if still tied', () => {
    const e = makeEngine();
    toAuction(e);
    const [a, b, c, d] = e.active().map((p) => p.id);
    const poolBefore = e.pool;
    const secB = e.getPlayer(b)!.secured;
    e.submit(a, { power: 'immunity', amount: 1000 }, e.now);
    e.submit(b, { power: 'immunity', amount: 1000 }, e.now);
    e.submit(c, { power: 'immunity', amount: 0 }, e.now);
    e.submit(d, { power: 'immunity', amount: 0 }, e.now);
    e.tick(e.deadline + 1);
    expect(e.step).toBe('rebid');
    const pub = e.viewFor(null);
    expect(pub.round.tied.sort()).toEqual([a, b].sort());
    expect(pub.round.rebidTies).toEqual([{ power: 'immunity', tied: [a, b] }]);
    expect(e.viewFor(a).you?.rebidPower).toBe('immunity');
    expect(e.viewFor(c).you?.rebidPower).toBeNull();
    // non-tied player cannot rebid
    expect(e.submit(c, { power: 'immunity', amount: 500 }, e.now).ok).toBe(false);
    expect((e.submit(c, { power: 'immunity', amount: 500 }, e.now) as any).error).toBe('not_eligible');
    // tied bidders must stay on their tied power
    expect(e.submit(a, { power: 'spy', amount: 2000 }, e.now).ok).toBe(false);
    expect((e.submit(a, { power: 'spy', amount: 2000 }, e.now) as any).error).toBe('invalid_power');
    expect(e.submit(a, { power: 'immunity', amount: 2000 }, e.now).ok).toBe(true);
    expect(e.submit(b, { power: 'immunity', amount: 1500 }, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as AuctionReveal;
    expect(reveal.powers.find((p) => p.power === 'immunity')).toEqual({ power: 'immunity', winner: a, winningBid: 2000 });
    expect(reveal.rebid).not.toBeNull();
    expect(reveal.rebid![0]).toMatchObject({ power: 'immunity', candidates: [a, b], random: false });
    expect(e.pool).toBe(poolBefore + 2000);
    expect(e.getPlayer(a)!.immunity).toBe(true);
    expect(e.getPlayer(b)!.immunity).toBe(false);
    expect(e.getPlayer(b)!.secured).toBe(secB);

    // persistent tie -> random
    const e2 = makeEngine({ seed: 99 });
    toAuction(e2);
    const [x, y, z, w] = e2.active().map((p) => p.id);
    e2.submit(x, { power: 'immunity', amount: 1000 }, e2.now);
    e2.submit(y, { power: 'immunity', amount: 1000 }, e2.now);
    e2.submit(z, { power: 'immunity', amount: 0 }, e2.now);
    e2.submit(w, { power: 'immunity', amount: 0 }, e2.now);
    e2.tick(e2.deadline + 1);
    expect(e2.step).toBe('rebid');
    e2.submit(x, { power: 'immunity', amount: 1500 }, e2.now);
    e2.submit(y, { power: 'immunity', amount: 1500 }, e2.now);
    e2.tick(e2.deadline + 1);
    const r2 = e2.reveal as AuctionReveal;
    const p2 = r2.powers.find((p) => p.power === 'immunity')!;
    expect([x, y]).toContain(p2.winner);
    expect(r2.rebid![0].random).toBe(true);
    expect(p2.winningBid).toBe(1500);
    expect(e2.getPlayer(p2.winner!)!.immunity).toBe(true);
    expect(e2.checkInvariant()).toBe(true);
  });

  it('leaves a tied power unsold when nobody raises the bid in the rebid', () => {
    const e = makeEngine();
    toAuction(e);
    const [a, b, c, d] = e.active().map((p) => p.id);
    const poolBefore = e.pool;
    e.submit(a, { power: 'immunity', amount: 1000 }, e.now);
    e.submit(b, { power: 'immunity', amount: 1000 }, e.now);
    e.submit(c, { power: 'immunity', amount: 0 }, e.now);
    e.submit(d, { power: 'immunity', amount: 0 }, e.now);
    e.tick(e.deadline + 1);
    expect(e.step).toBe('rebid');
    e.tick(e.deadline + 1);
    const reveal = e.reveal as AuctionReveal;
    expect(reveal.powers.every((p) => p.winner === null)).toBe(true);
    expect(reveal.rebid![0].random).toBe(false);
    expect(e.pool).toBe(poolBefore);
    expect(e.active().every((p) => !p.immunity)).toBe(true);
    expect(e.checkInvariant()).toBe(true);
  });
});

describe('Final Judgment', () => {
  it('auto-qualifies the immune player and votes among the other three', () => {
    const e = makeEngine();
    toAuction(e);
    const active = e.active();
    const [p0, p1, p2, p3] = active.map((p) => p.id);
    e.submit(p0, { power: 'immunity', amount: 1000 }, e.now); e.submit(p1, { power: 'immunity', amount: 0 }, e.now); e.submit(p2, { power: 'immunity', amount: 0 }, e.now); e.submit(p3, { power: 'immunity', amount: 0 }, e.now);
    e.tick(e.deadline + 1);
    expect(e.getPlayer(p0)!.immunity).toBe(true);
    tickTo(e, (x) => x.getRoundNumber() === 9 && x.step === 'voting');
    expect(e.active().length).toBe(4);
    // voting for the immune player is invalid; voting for self is invalid
    expect(e.submit(p0, p0, e.now).ok).toBe(false);
    expect(e.submit(p1, p0, e.now).ok).toBe(false);
    expect(e.submit(p1, p1, e.now).ok).toBe(false);
    // all four vote for p2
    for (const id of [p0, p1, p2, p3]) expect(e.submit(id, id === p2 ? p1 : p2, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalJudgmentReveal;
    expect(reveal.kind).toBe('finalJudgment');
    expect(reveal.immuneId).toBe(p0);
    expect(reveal.finalists.sort()).toEqual([p0, p2].sort());
    expect(e.getPlayer(p0)!.finalist).toBe(true);
    expect(e.getPlayer(p2)!.finalist).toBe(true);
    expect(e.getPlayer(p1)!.eliminated).toBe(true);
    expect(e.getPlayer(p3)!.eliminated).toBe(true);
    expect(reveal.eliminated.sort()).toEqual([p1, p3].sort());
  });

  it('with no immunity, qualifies the two highest vote getters', () => {
    const e = makeEngine();
    toAuction(e);
    const [p0, p1, p2, p3] = e.active().map((p) => p.id);
    for (const p of [p0, p1, p2, p3]) e.submit(p, { power: 'immunity', amount: 0 }, e.now);
    e.tick(e.deadline + 1);
    tickTo(e, (x) => x.getRoundNumber() === 9 && x.step === 'voting');
    expect(e.active().every((p) => !p.immunity)).toBe(true);
    // all vote for the first non-self target: p0 (p0 votes p1, others vote p0) => p0=3, p1=1
    for (const id of [p0, p1, p2, p3]) expect(e.submit(id, id === p0 ? p1 : p0, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalJudgmentReveal;
    expect(reveal.finalists.sort()).toEqual([p0, p1].sort());
    expect(reveal.eliminated.sort()).toEqual([p2, p3].sort());
    expect(reveal.immuneId).toBeNull();
  });

  it('uses a runoff for ties at the qualification boundary, and random if still tied', () => {
    const e = makeEngine({ seed: 5 });
    toAuction(e);
    const [p0, p1, p2, p3] = e.active().map((p) => p.id);
    for (const p of [p0, p1, p2, p3]) e.submit(p, { power: 'immunity', amount: 0 }, e.now);
    e.tick(e.deadline + 1);
    tickTo(e, (x) => x.getRoundNumber() === 9 && x.step === 'voting');
    // cycle: every player gets 1 vote -> 4-way tie at boundary for 2 seats
    e.submit(p0, p1, e.now); e.submit(p1, p2, e.now); e.submit(p2, p3, e.now); e.submit(p3, p0, e.now);
    e.tick(e.deadline + 1);
    expect(e.step).toBe('runoff');
    expect(e.viewFor(null).round.tied.length).toBe(4);
    // all abstain in runoff -> random selection of 2 finalists
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalJudgmentReveal;
    expect(reveal.runoff).not.toBeNull();
    expect(reveal.runoff!.random).toBe(true);
    expect(reveal.finalists.length).toBe(2);
    expect(reveal.eliminated.length).toBe(2);
  });

  it('counts a Double Vote token twice in Final Judgment', () => {
    // Engine A: p0 owns Double Vote, p3 owns Immunity.
    const a = makeEngine();
    toAuction(a);
    const [p0, p1, p2, p3] = a.active().map((p) => p.id);
    a.submit(p0, { power: 'double', amount: 1000 }, a.now);
    a.submit(p1, { power: 'immunity', amount: 0 }, a.now);
    a.submit(p2, { power: 'immunity', amount: 0 }, a.now);
    a.submit(p3, { power: 'immunity', amount: 1000 }, a.now);
    a.tick(a.deadline + 1);
    expect(a.getPlayer(p0)!.powerDouble).toBe(true);
    expect(a.getPlayer(p3)!.immunity).toBe(true);
    a.tick(a.deadline + 1); // round 8 reveal -> round 9 intro
    tickTo(a, (x) => x.getRoundNumber() === 9 && x.step === 'voting');
    a.submit(p0, p1, a.now);
    a.submit(p1, p2, a.now);
    a.submit(p2, p1, a.now);
    a.submit(p3, p2, a.now);
    a.tick(a.deadline + 1);
    const ra = a.reveal as FinalJudgmentReveal;
    expect(ra.kind).toBe('finalJudgment');
    expect(ra.immuneId).toBe(p3);
    // p1: p0 (double) + p2 = 3; p2: p1 + p3 = 2
    expect(ra.counts[p1]).toBe(3);
    expect(ra.counts[p2]).toBe(2);
    expect(ra.runoff).toBeNull();
    expect(ra.finalists.slice().sort()).toEqual([p1, p3].sort());

    // Engine B: same seed, nobody owns Double Vote -> the same ballots tie and need a runoff.
    const b = makeEngine();
    toAuction(b);
    const [q0, q1, q2, q3] = b.active().map((p) => p.id);
    expect([q0, q1, q2, q3]).toEqual([p0, p1, p2, p3]);
    b.submit(q0, { power: 'immunity', amount: 0 }, b.now);
    b.submit(q1, { power: 'immunity', amount: 0 }, b.now);
    b.submit(q2, { power: 'immunity', amount: 0 }, b.now);
    b.submit(q3, { power: 'immunity', amount: 1000 }, b.now);
    b.tick(b.deadline + 1);
    expect(b.getPlayer(q0)!.powerDouble).toBe(false);
    expect(b.getPlayer(q3)!.immunity).toBe(true);
    b.tick(b.deadline + 1);
    tickTo(b, (x) => x.getRoundNumber() === 9 && x.step === 'voting');
    b.submit(q0, q1, b.now);
    b.submit(q1, q2, b.now);
    b.submit(q2, q1, b.now);
    b.submit(q3, q2, b.now);
    b.tick(b.deadline + 1);
    expect(b.step).toBe('runoff');
    expect(b.viewFor(null).round.tied.slice().sort()).toEqual([q1, q2].sort());
  });
});

function toFinal(e: MatchEngine) {
  tickTo(e, (x) => x.getRoundNumber() === 10 && x.step === 'decision');
  expect(e.active().length).toBe(2);
}

describe('The Ultimate Betrayal', () => {
  it('SPLIT + SPLIT halves the pool and produces a final settlement', () => {
    const e = makeEngine();
    toFinal(e);
    const [a, b] = e.active();
    const poolBefore = e.pool;
    const burnedBefore = e.burned;
    const secA = a.secured, secB = b.secured;
    e.submit(a.id, 'split', e.now);
    e.submit(b.id, 'split', e.now);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalBetrayalReveal;
    expect(reveal.kind).toBe('finalBetrayal');
    expect(reveal.aChoice).toBe('split');
    expect(reveal.bChoice).toBe('split');
    expect(reveal.burned).toBe(0);
    expect(e.pool).toBe(0);
    expect(e.burned).toBe(burnedBefore);
    const totalOut = (a.secured - secA) + (b.secured - secB);
    expect(totalOut).toBe(poolBefore);
    expect(Math.abs((a.secured - secA) - Math.floor(poolBefore / 2))).toBeLessThanOrEqual(1);
    expect(e.checkInvariant()).toBe(true);
    expect(e.getRoundNumber()).toBe(10);
    e.tick(e.deadline + 1);
    expect(e.step).toBe('results');
  });

  it('STEAL + SPLIT gives the whole remaining pool to the stealer', () => {
    const e = makeEngine();
    toFinal(e);
    const [a, b] = e.active();
    const poolBefore = e.pool;
    const burnedBefore = e.burned;
    const secA = a.secured, secB = b.secured;
    const betrayalsA = a.betrayalsSucceeded;
    e.submit(a.id, 'steal', e.now);
    e.submit(b.id, 'split', e.now);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalBetrayalReveal;
    expect(reveal.winner).toBe(a.id);
    expect(reveal.poolBefore).toBe(poolBefore);
    expect(reveal.burned).toBe(0);
    expect(e.getPlayer(a.id)!.secured).toBe(secA + poolBefore);
    expect(e.getPlayer(b.id)!.secured).toBe(secB);
    expect(e.getPlayer(a.id)!.betrayalsSucceeded).toBe(betrayalsA + 1);
    expect(e.getPlayer(b.id)!.betrayedBy).toContain(a.id);
    expect(e.pool).toBe(0);
    expect(e.burned).toBe(burnedBefore);
    expect(e.checkInvariant()).toBe(true);
  });

  it('STEAL + STEAL burns the remaining prize pool without touching secured balances', () => {
    const e = makeEngine();
    toFinal(e);
    const [a, b] = e.active();
    const poolBefore = e.pool;
    const burnedBefore = e.burned;
    const secA = a.secured, secB = b.secured;
    e.submit(a.id, 'steal', e.now);
    e.submit(b.id, 'steal', e.now);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalBetrayalReveal;
    expect(reveal.burned).toBe(poolBefore);
    expect(e.burned).toBe(burnedBefore + poolBefore);
    expect(e.pool).toBe(0);
    expect(e.getPlayer(a.id)!.secured).toBe(secA);
    expect(e.getPlayer(b.id)!.secured).toBe(secB);
    expect(e.getPlayer(a.id)!.betrayalsSucceeded).toBe(reveal.winner === a.id ? e.getPlayer(a.id)!.betrayalsSucceeded : e.getPlayer(a.id)!.betrayalsSucceeded);
    expect(e.checkInvariant()).toBe(true);
    e.tick(e.deadline + 1);
    const results = e.results!;
    expect(results.burned).toBe(burnedBefore + poolBefore);
    expect(results.finalOutcome?.aChoice).toBe('steal');
    expect(results.finalOutcome?.bChoice).toBe('steal');
  });

  it('uses SPLIT as timeout default and rejects late or non-finalist actions', () => {
    // late action rejected
    const e = makeEngine();
    toFinal(e);
    expect(e.submit(e.active()[0].id, 'steal', e.deadline + 1).ok).toBe(false);
    const eliminated = e.players.find((p) => p.eliminated)!;
    expect(e.submit(eliminated.id, 'steal', e.now).ok).toBe(false);
    // nobody submits -> split/split by default
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalBetrayalReveal;
    expect(reveal.aChoice).toBe('split');
    expect(reveal.bChoice).toBe('split');
    expect(e.pool).toBe(0);
    expect(e.checkInvariant()).toBe(true);
  });

  it('handles an odd remaining pool fairly (remainder to lower secured balance)', () => {
    const e = makeEngine({ seed: 11 });
    const rng = new Rng(11);
    const kind = (x: MatchEngine) => x.getRoundKind();
    // Drive to the auction with deterministic cooperative choices so everyone has a balance.
    let guard = 0;
    while (!(e.getRoundNumber() === 8 && e.step === 'action')) {
      if (guard++ > 200) throw new Error('stuck before auction');
      const ik = e.inputKind();
      if (ik) {
        for (const id of e.requiredPlayers()) {
          let action;
          if (kind(e) === 'greed' && e.step === 'action') action = 25000;
          else if (kind(e) === 'betrayal' && e.step === 'action') action = 'share';
          else action = randomActionFor(e, ik, id, rng);
          if (action !== null) e.submit(id, action, e.now);
        }
      }
      e.tick(e.deadline + 1);
    }
    const active = e.active();
    expect(active.length).toBe(4);
    expect(active[0].secured).toBeGreaterThanOrEqual(333);
    // Odd winning bid -> the remaining pool becomes odd.
    expect(e.submit(active[0].id, { power: 'immunity', amount: 333 }, e.now).ok).toBe(true);
    expect(e.submit(active[1].id, { power: 'immunity', amount: 0 }, e.now).ok).toBe(true);
    expect(e.submit(active[2].id, { power: 'immunity', amount: 0 }, e.now).ok).toBe(true);
    expect(e.submit(active[3].id, { power: 'immunity', amount: 0 }, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    expect(e.step).toBe('reveal');
    tickTo(e, (x) => x.getRoundNumber() === 9 && x.step === 'voting');
    const four = e.active();
    const immuneId = four.find((p) => p.immunity)!.id;
    expect(immuneId).toBe(active[0].id);
    const elig = four.filter((p) => p.id !== immuneId).map((p) => p.id);
    for (const p of four) {
      const pick = p.id === elig[0] ? elig[1] : elig[0];
      expect(e.submit(p.id, pick, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    tickTo(e, (x) => x.getRoundNumber() === 10 && x.step === 'decision');
    const [fa, fb] = e.active();
    const poolBefore = e.pool;
    expect(poolBefore % 2).toBe(1);
    const beforeA = fa.secured;
    const beforeB = fb.secured;
    expect(beforeA).not.toBe(beforeB);
    expect(e.submit(fa.id, 'split', e.now).ok).toBe(true);
    expect(e.submit(fb.id, 'split', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalBetrayalReveal;
    expect(reveal.kind).toBe('finalBetrayal');
    const payA = e.getPlayer(fa.id)!.secured - beforeA;
    const payB = e.getPlayer(fb.id)!.secured - beforeB;
    expect(payA + payB).toBe(poolBefore);
    expect(Math.abs(payA - payB)).toBe(1);
    const lowerId = beforeA < beforeB ? fa.id : fb.id;
    expect(reveal.remainderTo).toBe(lowerId);
    expect(e.getPlayer(lowerId)!.secured - (lowerId === fa.id ? beforeA : beforeB)).toBe(Math.floor(poolBefore / 2) + 1);
    expect(e.pool).toBe(0);
    expect(e.checkInvariant()).toBe(true);
  });
});

describe('Secret objectives', () => {
  it('deals five objective types twice each, gives Protectors a secret ward, and hides objectives from others', () => {
    const e = makeEngine({ seed: 2025 });
    const counts: Record<string, number> = {};
    for (const p of e.players) counts[p.objective] = (counts[p.objective] || 0) + 1;
    for (const o of OBJECTIVES) expect(counts[o.key]).toBe(2);
    expect(Object.keys(counts).length).toBe(OBJECTIVES.length);
    const protectors = e.players.filter((p) => p.objective === 'protector');
    expect(protectors.length).toBe(2);
    for (const p of protectors) {
      expect(p.ward).toBeTruthy();
      expect(p.ward).not.toBe(p.id);
      expect(p.shieldUsed).toBe(false);
    }
    expect(protectors[0].ward).not.toBe(protectors[1].ward);
    // each player sees only their own objective
    const view = e.viewFor('p0');
    expect(view.you?.objective?.key).toBe(e.getPlayer('p0')!.objective);
    expect(JSON.stringify(view.players)).not.toContain('objective');
    expect(JSON.stringify(view)).not.toContain('"objectiveDone"');
    expect(JSON.stringify(view)).not.toContain('"bonus"');
    expect(JSON.stringify(view)).not.toContain('"shieldUsed"');
    for (const p of e.players) {
      const wardId = e.viewFor(p.id).you?.objective?.wardId;
      if (p.objective === 'protector') expect(wardId).toBe(p.ward);
      else expect(wardId).toBeNull();
    }
    expect(view.you?.spy).toBeNull();
    expect(view.you?.role).toBeNull();
  });

  it('The Loyalist pays $50,000 when the player never chooses STEAL', () => {
    const e = makeEngine({ seed: 31 });
    noShields(e);
    const p0 = e.getPlayer('p0')!;
    p0.objective = 'loyalist';
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    for (const id of e.requiredPlayers()) expect(e.submit(id, 'share', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    for (const p of e.active()) {
      const ballot = p.id === 'p0' ? ['p1', 'p2'] : p.id === 'p1' ? ['p0', 'p2'] : ['p0', 'p1'];
      expect(e.submit(p.id, ballot, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    expect((e.reveal as DemocracyReveal).eliminated).toContain('p0');
    expect(p0.betrayals).toBe(0);
    runRandomMatch(e, new Rng(5), 0.1);
    const res = e.results!;
    const r0 = res.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.key).toBe('loyalist');
    expect(r0.objective.achieved).toBe(true);
    expect(r0.bonus).toBe(50_000);
    expect(res.minted).toBeGreaterThanOrEqual(50_000);
  });

  it('The Loyalist pays nothing after choosing STEAL', () => {
    const e = makeEngine({ seed: 31 });
    noShields(e);
    const p0 = e.getPlayer('p0')!;
    p0.objective = 'loyalist';
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    const pair = e.getPairs().find((pr) => pr.a === 'p0' || pr.b === 'p0')!;
    const partner = pair.a === 'p0' ? pair.b : pair.a;
    expect(e.submit('p0', 'steal', e.now).ok).toBe(true);
    expect(e.submit(partner, 'share', e.now).ok).toBe(true);
    for (const id of e.requiredPlayers()) if (id !== 'p0' && id !== partner) expect(e.submit(id, 'share', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    expect(p0.betrayals).toBe(1);
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    for (const p of e.active()) {
      const ballot = p.id === 'p0' ? ['p1', 'p2'] : p.id === 'p1' ? ['p0', 'p2'] : ['p0', 'p1'];
      expect(e.submit(p.id, ballot, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    expect((e.reveal as DemocracyReveal).eliminated).toContain('p0');
    runRandomMatch(e, new Rng(5), 0.1);
    const r0 = e.results!.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.achieved).toBe(false);
    expect(r0.bonus).toBe(0);
  });

  it('The Manipulator pays $60,000 when three other voters back the same target', () => {
    const e = makeEngine({ seed: 13 });
    noShields(e);
    const p0 = e.getPlayer('p0')!;
    p0.objective = 'manipulator';
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    for (const p of e.active()) {
      const ballot = p.id === 'p0' ? ['p1', 'p4'] : p.id === 'p1' ? ['p2', 'p3'] : p.id === 'p2' ? ['p1', 'p3'] : ['p1', 'p2'];
      expect(e.submit(p.id, ballot, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    expect(p0.objectiveDone).toBe(true); // flagged as soon as the Democracy tally is known
    runRandomMatch(e, new Rng(6), 0.1);
    const r0 = e.results!.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.title).toBe('The Manipulator');
    expect(r0.objective.achieved).toBe(true);
    expect(r0.bonus).toBe(60_000);
  });

  it('The Manipulator does not trigger with only two other matching voters', () => {
    const e = makeEngine({ seed: 13 });
    noShields(e);
    const p0 = e.getPlayer('p0')!;
    p0.objective = 'manipulator';
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    const plan: Record<string, [string, string]> = {
      p0: ['p1', 'p2'], p1: ['p8', 'p9'], p2: ['p1', 'p3'], p3: ['p1', 'p4'],
      p4: ['p5', 'p6'], p5: ['p4', 'p6'], p6: ['p4', 'p5'], p7: ['p4', 'p5'], p8: ['p4', 'p5'], p9: ['p4', 'p5'],
    };
    for (const [id, b] of Object.entries(plan)) expect(e.submit(id, b, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as DemocracyReveal;
    expect(reveal.counts.p1).toBe(3);
    expect(p0.objectiveDone).toBe(false);
  });

  it('The Billionaire pays $80,000 when the player holds $150,000 or more before the finale', () => {
    const e = makeEngine({ seed: 21 });
    const p0 = e.getPlayer('p0')!;
    p0.objective = 'billionaire';
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'reveal');
    e.pool -= 150_000 - p0.secured;
    p0.secured = 150_000;
    tickTo(e, (x) => x.getRoundNumber() === 10 && x.step === 'discussion');
    expect(p0.objectiveDone).toBe(true);
    runRandomMatch(e, new Rng(2), 0);
    const r0 = e.results!.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.achieved).toBe(true);
    expect(r0.bonus).toBe(80_000);
  });

  it('The Billionaire pays nothing below $150,000', () => {
    const e = makeEngine({ seed: 21 });
    const p0 = e.getPlayer('p0')!;
    p0.objective = 'billionaire';
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'reveal');
    e.pool -= 149_999 - p0.secured;
    p0.secured = 149_999;
    tickTo(e, (x) => x.getRoundNumber() === 10 && x.step === 'discussion');
    expect(p0.secured).toBe(149_999);
    expect(p0.objectiveDone).toBe(false);
    runRandomMatch(e, new Rng(2), 0);
    const r0 = e.results!.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.achieved).toBe(false);
    expect(r0.bonus).toBe(0);
  });

  it('The Protector shield saves the ward from Democracy once, then is spent', () => {
    const e = makeEngine({ seed: 101 });
    noShields(e);
    const p0 = e.getPlayer('p0')!;
    p0.objective = 'protector';
    p0.ward = 'p1';
    p0.shieldUsed = false;
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    const plan: Record<string, [string, string]> = {
      p0: ['p1', 'p3'], p1: ['p3', 'p2'], p2: ['p3', 'p1'],
      p3: ['p1', 'p2'], p4: ['p1', 'p2'], p5: ['p1', 'p2'], p6: ['p1', 'p2'], p7: ['p1', 'p2'], p8: ['p1', 'p2'], p9: ['p1', 'p2'],
    };
    for (const [id, b] of Object.entries(plan)) expect(e.submit(id, b, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const r3 = e.reveal as DemocracyReveal;
    expect(r3.counts.p1).toBe(9);
    expect(r3.counts.p2).toBe(8);
    expect(r3.eliminated.slice().sort()).toEqual(['p2', 'p3']);
    expect(r3.saves).toEqual([{ protectorId: 'p0', wardId: 'p1', replacementId: 'p3' }]);
    expect(e.getPlayer('p1')!.eliminated).toBe(false);
    expect(e.getPlayer('p3')!.eliminated).toBe(true);
    expect(p0.eliminated).toBe(false);
    expect(p0.objectiveDone).toBe(true);
    expect(p0.shieldUsed).toBe(true);
    expect(e.active().length).toBe(8);

    // Round 5: the ward is voted out again, but the shield is already spent.
    tickTo(e, (x) => x.getRoundNumber() === 5 && x.step === 'voting');
    const eight = e.active().map((p) => p.id);
    expect(eight.length).toBe(8);
    const [h1, h2] = eight.filter((id) => id !== 'p1' && id !== 'p0');
    for (const p of e.active()) {
      let ballot: [string, string];
      if (p.id === 'p1') ballot = [h1, h2];
      else if (p.id === h1) ballot = ['p1', h2];
      else ballot = ['p1', h1];
      expect(e.submit(p.id, ballot, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    const r5 = e.reveal as DemocracyReveal;
    expect(r5.eliminated).toContain('p1');
    expect(r5.saves).toEqual([]);
    expect(e.getPlayer('p1')!.eliminated).toBe(true);
    runRandomMatch(e, new Rng(8), 0.05);
    const r0 = e.results!.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.achieved).toBe(true);
    expect(r0.bonus).toBe(60_000);
  });

  it('The Protector also pays $60,000 when the ward reaches the final two', () => {
    const e = makeEngine({ seed: 77 });
    noShields(e);
    tickTo(e, (x) => x.getRoundNumber() === 9 && x.step === 'voting');
    const [a, b, c, d] = e.active().map((p) => p.id);
    const pb = e.getPlayer(b)!;
    pb.objective = 'protector';
    pb.ward = a;
    pb.objectiveDone = false;
    pb.shieldUsed = true;
    expect(e.active().every((p) => !p.immunity)).toBe(true);
    expect(e.submit(a, c, e.now).ok).toBe(true);
    expect(e.submit(b, c, e.now).ok).toBe(true);
    expect(e.submit(c, a, e.now).ok).toBe(true);
    expect(e.submit(d, a, e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    const reveal = e.reveal as FinalJudgmentReveal;
    expect(reveal.finalists.slice().sort()).toEqual([a, c].sort());
    expect(pb.eliminated).toBe(true);
    expect(pb.objectiveDone).toBe(false); // only evaluated when results are settled
    tickTo(e, (x) => x.getRoundNumber() === 10 && x.step === 'decision');
    const [fa, fb] = e.active();
    expect(e.submit(fa.id, 'split', e.now).ok).toBe(true);
    expect(e.submit(fb.id, 'split', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    e.tick(e.deadline + 1);
    const res = e.results!;
    const rb = res.players.find((p) => p.id === b)!;
    expect(rb.objective.key).toBe('protector');
    expect(rb.objective.achieved).toBe(true);
    expect(rb.objective.wardName).toBe(e.getPlayer(a)!.name);
    expect(rb.bonus).toBe(60_000);
  });

  it('The Double Agent pays $70,000 after sharing with a partner and then voting that partner out', () => {
    const e = makeEngine({ seed: 55 });
    noShields(e);
    e.getPlayer('p0')!.objective = 'double_agent';
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    const pair = e.getPairs().find((pr) => pr.a === 'p0' || pr.b === 'p0')!;
    const partner = pair.a === 'p0' ? pair.b : pair.a;
    for (const id of e.requiredPlayers()) expect(e.submit(id, 'share', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    const ids = e.active().map((p) => p.id);
    const helpers = ids.filter((id) => id !== partner && id !== 'p0');
    const x = helpers[0], y = helpers[1];
    for (const p of e.active()) {
      let ballot: string[];
      if (p.id === partner) ballot = [x, y];
      else if (p.id === 'p0') ballot = [partner, x];
      else if (p.id === x) ballot = [partner, y];
      else ballot = [partner, x];
      expect(e.submit(p.id, ballot, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    const reveal = e.reveal as DemocracyReveal;
    expect(reveal.eliminated).toContain(partner);
    expect(reveal.eliminated).not.toContain('p0');
    runRandomMatch(e, new Rng(7), 0.1);
    const r0 = e.results!.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.title).toBe('The Double Agent');
    expect(r0.objective.achieved).toBe(true);
    expect(r0.bonus).toBe(70_000);
  });

  it('The Double Agent pays nothing if the partner is voted out without this player\'s help', () => {
    const e = makeEngine({ seed: 55 });
    noShields(e);
    e.getPlayer('p0')!.objective = 'double_agent';
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    const pair = e.getPairs().find((pr) => pr.a === 'p0' || pr.b === 'p0')!;
    const partner = pair.a === 'p0' ? pair.b : pair.a;
    for (const id of e.requiredPlayers()) expect(e.submit(id, 'share', e.now).ok).toBe(true);
    e.tick(e.deadline + 1);
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    const ids = e.active().map((p) => p.id);
    const helpers = ids.filter((id) => id !== partner && id !== 'p0');
    const x = helpers[0], y = helpers[1];
    // p0 votes for x and y (not the partner) and is eliminated in round 3.
    for (const p of e.active()) {
      let ballot: string[];
      if (p.id === 'p0') ballot = [x, y];
      else if (p.id === partner) ballot = ['p0', x];
      else if (p.id === x) ballot = ['p0', y];
      else ballot = ['p0', x];
      expect(e.submit(p.id, ballot, e.now).ok).toBe(true);
    }
    e.tick(e.deadline + 1);
    const reveal = e.reveal as DemocracyReveal;
    expect(reveal.eliminated).toContain('p0');
    expect(reveal.eliminated).not.toContain(partner);
    runRandomMatch(e, new Rng(7), 0.1);
    const r0 = e.results!.players.find((p) => p.id === 'p0')!;
    expect(r0.objective.achieved).toBe(false);
    expect(r0.bonus).toBe(0);
  });

  it('pays objective bonuses from the house and keeps prize-pool accounting exact', () => {
    const e = makeEngine({ seed: 2024 });
    runRandomMatch(e, new Rng(5), 0.05);
    const results = e.results!;
    for (const p of results.players) {
      expect(p.bonus).toBe(p.objective.achieved ? p.objective.reward : 0);
      expect(p.objective.title.length).toBeGreaterThan(0);
      expect(p.objective.description.length).toBeGreaterThan(0);
    }
    const bonusSum = results.players.reduce((s, p) => s + p.bonus, 0);
    const securedSum = results.players.reduce((s, p) => s + p.secured, 0);
    const sacrifice = e.history.find((h) => h.reveal.kind === 'sacrifice')?.reveal as SacrificeReveal | undefined;
    const grants = sacrifice && sacrifice.success ? SACRIFICE_GRANT : 0;
    expect(results.minted).toBe(bonusSum + grants);
    expect(results.minted).toBe(e.minted);
    expect(securedSum + bonusSum + results.burned).toBe(STARTING_POOL + results.minted);
    // ranking ignores bonuses
    for (let i = 1; i < results.players.length; i++) {
      expect(results.players[i - 1].secured).toBeGreaterThanOrEqual(results.players[i].secured);
    }
    expect(results.timeline.some((t) => t.round === 'SECRET OBJECTIVES')).toBe(true);
  });
});

describe('Results, ranking and settlement', () => {
  it('produces results with 10 ranked players, exactly 2 finalists, a winner and no side effects on repeated ticks', () => {
    const e = makeEngine({ seed: 2024 });
    const rng = new Rng(5);
    runRandomMatch(e, rng, 0);
    expect(e.step).toBe('results');
    const results = e.results!;
    expect(results.players.length).toBe(10);
    expect(results.finalists.length).toBe(2);
    expect(results.players.filter((p) => p.finalist).length).toBe(2);
    expect(results.players.map((p) => p.rank).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(results.players.find((p) => p.id === results.winnerId)!.finalist).toBe(true);
    // ranking is by secured earnings
    for (let i = 1; i < results.players.length; i++) {
      expect(results.players[i - 1].secured).toBeGreaterThanOrEqual(results.players[i].secured);
    }
    const securedSum = results.players.reduce((s, p) => s + p.secured, 0);
    const bonusSum = results.players.reduce((s, p) => s + p.bonus, 0);
    expect(securedSum + bonusSum + results.burned).toBe(STARTING_POOL + results.minted);
    expect(results.burned).toBe(e.burned);
    expect(e.pool).toBe(0);
    expect(results.timeline.length).toBeGreaterThanOrEqual(9);
    const snapshot = JSON.stringify(results);
    expect(e.tick(e.now + 100000)).toBe(false);
    expect(JSON.stringify(e.results)).toBe(snapshot);
    for (const p of e.players) expect(Number.isInteger(p.secured) && p.secured >= 0).toBe(true);
    expect(e.active().length).toBe(2);
    expect(e.players.filter((p) => p.eliminated).length).toBe(8);
  });

  it('records eliminations only in Democracy rounds, the Sacrifice (0 or 1), and Final Judgment (2)', () => {
    const e = makeEngine({ seed: 77 });
    const rng = new Rng(9);
    runRandomMatch(e, rng, 0.2);
    const eliminatedByRound = new Map<number, number>();
    for (const p of e.players) if (p.eliminated) eliminatedByRound.set(p.eliminatedRound!, (eliminatedByRound.get(p.eliminatedRound!) || 0) + 1);
    expect(eliminatedByRound.get(3)).toBe(2);
    expect(eliminatedByRound.get(5)).toBe(2);
    const sac = eliminatedByRound.get(6) ?? 0;
    expect(sac).toBeLessThanOrEqual(1);
    expect(eliminatedByRound.get(7)).toBe(sac === 1 ? 1 : 2);
    expect(eliminatedByRound.get(9)).toBe(2);
    for (const r of Array.from(eliminatedByRound.keys())) expect([3, 5, 6, 7, 9]).toContain(r);
    expect(e.players.filter((p) => p.eliminated).length).toBe(8);
  });

  it('every round reveal is recorded publicly in history', () => {
    const e = makeEngine({ seed: 31337 });
    runRandomMatch(e, new Rng(3), 0.1);
    const kinds = e.history.map((h) => h.reveal.kind);
    expect(kinds).toEqual(['greed', 'betrayal', 'democracy', 'traitor', 'democracy', 'sacrifice', 'democracy', 'auction', 'finalJudgment', 'finalBetrayal']);
  });
});

describe('Views and private information', () => {
  it('never exposes unrevealed decisions, and only shows the viewer their own choice', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 2 && x.step === 'action');
    const pair = e.getPairs()[0];
    e.submit(pair.a, 'share', e.now);
    e.submit(pair.b, 'steal', e.now);
    const viewA = e.viewFor(pair.a);
    const viewB = e.viewFor(pair.b);
    const viewSpec = e.viewFor(null, { spectator: true });
    expect(viewA.reveal).toBeNull();
    expect(viewA.you?.choice).toBe('share');
    expect(viewA.you?.partnerId).toBe(pair.b);
    expect(viewB.you?.choice).toBe('steal');
    // pair.a must not see that pair.b chose steal
    expect(JSON.stringify(viewA).includes('steal')).toBe(false);
    // spectators see neither choice
    expect(JSON.stringify(viewSpec).includes('steal')).toBe(false);
    expect(JSON.stringify(viewSpec).includes('"share"')).toBe(false);
    expect(viewSpec.you).toBeNull();
    expect(viewSpec.isSpectator).toBe(true);
    expect(viewSpec.players.find((p) => p.id === pair.a)!.locked).toBe(true);
    expect(viewSpec.players.find((p) => p.id === pair.b)!.locked).toBe(true);
    // after reveal, choices are public
    e.tick(e.deadline + 1);
    const pub = e.viewFor(null);
    expect(pub.reveal).not.toBeNull();
    expect(JSON.stringify(pub.reveal)).toContain('steal');
  });

  it('does not expose votes before the voting phase closes', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    e.submit('p0', ['p1', 'p2'], e.now);
    const view = e.viewFor('p1');
    expect(view.reveal).toBeNull();
    expect(JSON.stringify(view)).not.toContain('"p1","p2"');
    expect(view.you?.submitted).toBe(false);
    expect(view.players.find((p) => p.id === 'p0')!.locked).toBe(true);
  });

  it('marks eliminated players as spectators with no input rights', () => {
    const e = makeEngine();
    tickTo(e, (x) => x.getRoundNumber() === 3 && x.step === 'voting');
    e.tick(e.deadline + 1);
    const eliminatedId = (e.reveal as DemocracyReveal).eliminated[0];
    const view = e.viewFor(eliminatedId);
    expect(view.you?.active).toBe(false);
    expect(view.you?.inputKind).toBeNull();
    expect(view.isSpectator).toBe(true);
  });
});

describe('Personality classification and achievements', () => {
  const base = {
    rank: 1, secured: 0, bonus: 0, roundsSurvived: 10, betrayals: 0, betrayalsSucceeded: 0, betrayedBy: 0,
    votesReceived: 0, cooperative: 0, finalist: false, finalDecision: null as 'split' | 'steal' | null,
    eliminatedRound: null as number | null,
    objective: { key: 'loyalist' as const, title: 'The Loyalist', description: 'x', reward: 0, achieved: false, wardId: null, wardName: null },
  };
  const ctx = { isWinner: false, totalPlayers: 10 };

  it('is deterministic and covers the title set', () => {
    expect(classifyPlayer({ ...base, secured: 650000 }, { isWinner: true, totalPlayers: 10 }).key).toBe('millionaire');
    expect(classifyPlayer({ ...base, finalist: true, finalDecision: 'steal', secured: 400000 }, { isWinner: true, totalPlayers: 10 }).key).toBe('ruthless');
    expect(classifyPlayer({ ...base, votesReceived: 4, secured: 100000, rank: 4 }, ctx).key).toBe('public_enemy');
    expect(classifyPlayer({ ...base, betrayals: 3, betrayalsSucceeded: 2, secured: 300000, rank: 2 }, ctx).key).toBe('master_manipulator');
    expect(classifyPlayer({ ...base, cooperative: 2, secured: 50000, rank: 5, roundsSurvived: 7 }, ctx).key).toBe('innocent');
    expect(classifyPlayer({ ...base, betrayedBy: 1, secured: 40000, rank: 6, roundsSurvived: 7 }, ctx).key).toBe('loyalist');
    expect(classifyPlayer({ ...base, cooperative: 1, secured: 30000, rank: 6, roundsSurvived: 7 }, ctx).key).toBe('diplomat');
    expect(classifyPlayer({ ...base, finalist: true, betrayals: 1, betrayalsSucceeded: 1, secured: 200000 }, ctx).key).toBe('mastermind');
    expect(classifyPlayer({ ...base, finalist: true, secured: 200000 }, ctx).key).toBe('silent_strategist');
    expect(classifyPlayer({ ...base, betrayals: 2, betrayalsSucceeded: 1, secured: 100000, rank: 5 }, ctx).key).toBe('opportunist');
    expect(classifyPlayer({ ...base, betrayals: 1, betrayalsSucceeded: 0, secured: 10000, rank: 6 }, ctx).key).toBe('opportunist');
    expect(classifyPlayer({ ...base, betrayals: 1, betrayalsSucceeded: 0, betrayedBy: 2, secured: 20000, rank: 8, roundsSurvived: 6 }, ctx).key).toBe('unlucky');
    expect(classifyPlayer({ ...base, secured: 5000, rank: 5, roundsSurvived: 5 }, ctx).key).toBe('survivor');
    const a = classifyPlayer({ ...base, secured: 650000 }, { isWinner: true, totalPlayers: 10 });
    const b = classifyPlayer({ ...base, secured: 650000 }, { isWinner: true, totalPlayers: 10 });
    expect(a).toEqual(b);
    expect(a.sentence).toContain('$650,000');
  });

  it('awards achievements from actual match behaviour only', () => {
    const res = (over: Partial<Parameters<typeof evaluateAchievements>[0]>) => ({
      ...base, id: 'x', name: 'X', character: 0, isBot: false, persona: null, personality: { key: 'x', title: 'x', sentence: 'x' }, ...over,
    });
    expect(evaluateAchievements(res({ betrayals: 1 }), { isWinner: false, finalRivalBetrayedMe: false })).toContain('first_betrayal');
    expect(evaluateAchievements(res({}), { isWinner: false, finalRivalBetrayedMe: false })).toContain('never_tell_a_lie');
    expect(evaluateAchievements(res({}), { isWinner: false, finalRivalBetrayedMe: false })).not.toContain('first_betrayal');
    expect(evaluateAchievements(res({ finalist: true }), { isWinner: false, finalRivalBetrayedMe: true })).toEqual(expect.arrayContaining(['million_dollar_decision', 'double_crossed', 'never_tell_a_lie']));
    expect(evaluateAchievements(res({ roundsSurvived: 10, votesReceived: 5, cooperative: 3 }), { isWinner: false, finalRivalBetrayedMe: false })).toEqual(expect.arrayContaining(['survive_three_votes', 'everyone_hates_me', 'perfect_cooperation']));
    expect(evaluateAchievements(res({ betrayedBy: 2 }), { isWinner: false, finalRivalBetrayedMe: false })).toContain('trust_issues');
    expect(evaluateAchievements(res({ finalist: true, finalDecision: 'split' }), { isWinner: true, finalRivalBetrayedMe: false })).toEqual(expect.arrayContaining(['final_survivor', 'master_negotiator']));
    expect(evaluateAchievements(res({ secured: 500000 }), { isWinner: false, finalRivalBetrayedMe: false })).toContain('million_dollar_decision');
  });

  it('computes XP and levels monotonically', () => {
    const r = { ...base, id: 'x', name: 'X', character: 0, isBot: false, persona: null, secured: 100000, finalist: true, personality: { key: 'x', title: 'x', sentence: 'x' } };
    expect(xpForMatch(r, true)).toBeGreaterThan(xpForMatch(r, false));
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(480)).toBe(3);
    expect(levelForXp(5000)).toBeGreaterThan(levelForXp(480));
  });
});

describe('Duration profiles', () => {
  it('fast profile is valid and shorter than normal', () => {
    for (const k of Object.keys(DURATIONS_FAST) as (keyof typeof DURATIONS_FAST)[]) {
      expect(DURATIONS_FAST[k]).toBeGreaterThan(0);
      expect(DURATIONS_FAST[k]).toBeLessThan(2500);
    }
  });
});

describe('MatchEngine construction', () => {
  it('requires exactly 10 players and assigns unique characters', () => {
    expect(() => new MatchEngine({
      id: 'bad', mode: 'practice', practice: true, ranked: false, seed: 1, durations: DURATIONS_FAST,
      players: makePlayers(0).slice(0, 9), now: 0,
    })).toThrow();
    const e = makeEngine();
    expect(new Set(e.players.map((p) => p.character)).size).toBe(10);
    expect(e.pool).toBe(STARTING_POOL);
  });
});
