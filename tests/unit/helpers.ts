import { MatchEngine } from '../../src/engine/match';
import { Rng } from '../../src/engine/rng';
import {
  BOT_PERSONAS, DURATIONS_FAST, DURATIONS_NORMAL,
} from '../../src/engine/types';
import type { ActionValue, AuctionPower, Durations, InputKind, MatchConfig, PlayerSeed } from '../../src/engine/types';

export function makePlayers(humanCount = 0): PlayerSeed[] {
  const out: PlayerSeed[] = [];
  for (let i = 0; i < 10; i++) {
    const isBot = i >= humanCount;
    out.push({
      id: `p${i}`,
      name: isBot ? `CPU ${['Vex', 'Nova', 'Rook', 'Zara', 'Milo', 'Kira', 'Otis', 'Luna', 'Dex'][i - humanCount] ?? 'Bot'}` : `Human ${i + 1}`,
      character: i,
      isBot,
      botPersona: isBot ? BOT_PERSONAS[(i - humanCount) % BOT_PERSONAS.length] : null,
    });
  }
  return out;
}

export function makeEngine(opts: Partial<MatchConfig> & { seed?: number; durations?: Durations } = {}): MatchEngine {
  const players = opts.players ?? makePlayers(0);
  return new MatchEngine({
    id: opts.id ?? 'test-match',
    mode: opts.mode ?? 'practice',
    practice: opts.practice ?? true,
    ranked: opts.ranked ?? false,
    seed: opts.seed ?? 1234,
    players,
    durations: opts.durations ?? DURATIONS_FAST,
    now: opts.now ?? 0,
  });
}

export function tickTo(eng: MatchEngine, pred: (e: MatchEngine) => boolean, max = 600): void {
  let n = 0;
  while (!pred(eng)) {
    if (++n > max) throw new Error(`tickTo timeout at round ${eng.getRoundNumber()} step ${eng.step}`);
    eng.tick(eng.deadline + 1);
  }
}

// Neutralise every Protector shield (keeps objectives intact) so tests can assert exact eliminations.
export function noShields(eng: MatchEngine): void {
  for (const p of eng.players) { p.shieldUsed = true; p.ward = null; }
}

export function submitAll(eng: MatchEngine, action: (id: string) => ActionValue | null): void {
  for (const id of eng.requiredPlayers()) {
    const a = action(id);
    if (a !== null) eng.submit(id, a, eng.now);
  }
}

export function randomActionFor(eng: MatchEngine, ik: InputKind, playerId: string, rng: Rng): ActionValue | null {
  const me = eng.getPlayer(playerId)!;
  const active = eng.active();
  switch (ik) {
    case 'greed':
      return rng.pick([0, 10000, 25000, 50000, 100000]);
    case 'betrayal':
      return rng.chance(0.5) ? 'steal' : 'share';
    case 'sacrifice':
      return rng.chance(0.3) ? 'volunteer' : 'stay';
    case 'auction': {
      const power = rng.pick<AuctionPower>(['immunity', 'spy', 'double']);
      return { power, amount: rng.chance(0.15) ? 0 : rng.int(0, Math.min(me.secured, 60000)) };
    }
    case 'rebid': {
      const power = eng.getRebidPower(playerId) ?? 'immunity';
      return { power, amount: rng.chance(0.15) ? 0 : rng.int(0, Math.min(me.secured, 60000)) };
    }
    case 'final':
      return rng.chance(0.5) ? 'steal' : 'split';
    case 'vote2': {
      const others = active.filter((p) => p.id !== playerId).map((p) => p.id);
      const sh = rng.shuffle(others);
      return [sh[0], sh[1]];
    }
    case 'vote1': {
      const immune = active.find((p) => p.immunity);
      const elig = active.filter((p) => p.id !== playerId && (!immune || p.id !== immune.id)).map((p) => p.id);
      if (elig.length === 0) return null;
      return rng.pick(elig);
    }
    case 'runoff': {
      const tied = eng.getTiedIds().filter((id) => id !== playerId);
      if (tied.length === 0) return null;
      return rng.pick(tied);
    }
  }
}

export interface RandomMatchStats {
  ticks: number;
  finalOutcome: string | null;
  hadRunoff: boolean;
  hadRebid: boolean;
  finalists: number;
}

export function runRandomMatch(eng: MatchEngine, rng: Rng, skipChance = 0.12): RandomMatchStats {
  let ticks = 0;
  let finalOutcome: string | null = null;
  let hadRunoff = false;
  let hadRebid = false;
  while (eng.step !== 'results') {
    if (ticks > 300) throw new Error('match did not terminate');
    if (eng.step === 'runoff') hadRunoff = true;
    if (eng.step === 'rebid') hadRebid = true;
    const ik = eng.inputKind();
    if (ik) {
      for (const id of eng.requiredPlayers()) {
        if (rng.chance(skipChance)) continue; // simulate timeouts
        const action = randomActionFor(eng, ik, id, rng);
        if (action !== null) eng.submit(id, action, eng.now);
      }
    }
    eng.tick(eng.deadline + 1);
    ticks++;
    if (!eng.checkInvariant()) throw new Error(`currency invariant broken at round ${eng.getRoundNumber()} step ${eng.step}`);
    const p = eng.getPlayer('p0')!;
    if (p.secured < 0) throw new Error('negative balance');
    if (eng.pool < 0) throw new Error('negative pool');
  }
  const results = eng.results!;
  const finalR = [...eng.history].reverse().find((h) => h.reveal.kind === 'finalBetrayal')?.reveal;
  if (finalR && finalR.kind === 'finalBetrayal') {
    finalOutcome = `${finalR.aChoice}/${finalR.bChoice}`;
  }
  return { ticks, finalOutcome, hadRunoff, hadRebid, finalists: results.finalists.length };
}

export { DURATIONS_FAST, DURATIONS_NORMAL };
