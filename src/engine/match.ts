import { Rng } from './rng';
import {
  AUCTION_POWERS, GREED_LIMIT, GREED_OPTIONS, OBJECTIVE_BILLIONAIRE_TARGET, OBJECTIVE_BY_KEY,
  OBJECTIVE_MANIPULATOR_NEEDED, OBJECTIVES, ROUND_SEQUENCE, SACRIFICE_BURN, SACRIFICE_GRANT,
  STARTING_POOL, TRAITOR_BONUS, TRAITOR_VOTES_NEEDED,
} from './types';
import type {
  ActionValue, AuctionPower, AuctionRebidInfo, AuctionReveal, BetrayalReveal,
  DemocracyReveal, Durations, FinalBetrayalReveal, FinalJudgmentReveal, GreedReveal, InputKind,
  MatchConfig, MatchResults, ObjectiveKey, PairInfo, PlayerResult, PlayerState, PrivateObjective,
  PrivateView, ProtectorSave, PublicPlayer, PublicState, RevealData, RevealRecord, RoundKind,
  RoundPublic, RunoffInfo, SacrificeReveal, Step, TimelineEntry, TraitorReveal, Vote1Ballot,
  Vote2Ballot,
} from './types';
import { classifyPlayer } from './profile';
import type { LedgerEntry } from './ledger';

type AuctionBidAction = { power: AuctionPower; amount: number };

export interface SubmitOk { ok: true; duplicate?: boolean }
export interface SubmitFail { ok: false; error: string }
export type SubmitResult = SubmitOk | SubmitFail;

interface RunoffCtx {
  context: 'democracy' | 'finalJudgment';
  candidates: string[];
  seats: number;
  locked: string[];
  immuneId: string | null;
  initialBallots: Vote2Ballot[] | Vote1Ballot[];
  initialCounts: Record<string, number>;
}

interface AuctionWinner { id: string; amount: number; }

interface RebidCtx {
  ties: { power: AuctionPower; tied: string[] }[];
  tiedIds: string[];
  powerOf: Map<string, AuctionPower>;
  originalBids: AuctionReveal['bids'];
  winners: Partial<Record<AuctionPower, AuctionWinner | null>>;
}

interface BoundaryResult {
  chosen: string[];
  tied: string[];
  need: number;
  direct: string[] | null;
  random: boolean;
}

export class MatchEngine {
  readonly id: string;
  readonly mode: MatchConfig['mode'];
  readonly practice: boolean;
  readonly ranked: boolean;
  readonly durations: Durations;
  readonly startedAt: number;
  readonly seed: number;

  readonly players: PlayerState[] = [];
  private readonly byId = new Map<string, PlayerState>();
  readonly rng: Rng;
  readonly ledger: LedgerEntry[] = [];

  pool = STARTING_POOL;
  burned = 0;
  minted = 0;
  now: number;
  version = 0;

  roundIndex = 0;
  roundKind: RoundKind = 'greed';
  step: Step = 'intro';
  phaseStartedAt: number;
  deadline: number;

  reveal: RevealData | null = null;
  results: MatchResults | null = null;
  history: RevealRecord[] = [];
  timeline: TimelineEntry[] = [];

  private actions = new Map<string, ActionValue>();
  private pairs: PairInfo[] = [];
  private runoffCtx: RunoffCtx | null = null;
  private rebidCtx: RebidCtx | null = null;
  private traitorId: string | null = null;
  private winnerId: string | null = null;
  private earlyGrace: number;

  constructor(config: MatchConfig) {
    if (config.players.length !== 10) throw new Error('A match needs exactly 10 players');
    this.id = config.id;
    this.mode = config.mode;
    this.practice = config.practice;
    this.ranked = config.ranked;
    this.durations = config.durations;
    this.seed = config.seed;
    this.rng = new Rng(config.seed);
    this.now = config.now;
    this.startedAt = config.now;
    this.phaseStartedAt = config.now;
    this.deadline = config.now;
    this.earlyGrace = Math.min(900, Math.max(150, Math.round(config.durations.intro * 0.25)));

    config.players.forEach((seedPlayer, i) => {
      const p: PlayerState = {
        id: seedPlayer.id,
        name: seedPlayer.name,
        character: Number.isInteger(seedPlayer.character) ? Math.max(0, Math.min(15, seedPlayer.character)) : i % 16,
        isBot: seedPlayer.isBot,
        persona: seedPlayer.isBot ? (seedPlayer.botPersona ?? 'strategic') : null,
        secured: 0,
        eliminated: false,
        eliminatedRound: null,
        immunity: false,
        finalist: false,
        finalDecision: null,
        connected: true,
        betrayals: 0,
        betrayalsSucceeded: 0,
        betrayedBy: [],
        votesReceived: 0,
        cooperative: 0,
        objective: 'loyalist',
        objectiveDone: false,
        bonus: 0,
        ward: null,
        shieldUsed: false,
        powerDouble: false,
        spyTarget: null,
      };
      this.players.push(p);
      this.byId.set(p.id, p);
    });
    // Avoid duplicate characters inside one match (cosmetic, but keeps the table readable).
    const used = new Set<number>();
    for (const p of this.players) {
      let c = p.character;
      let guard = 0;
      while (used.has(c) && guard < 16) { c = (c + 1) % 16; guard++; }
      p.character = used.size >= 16 ? p.character : c;
      used.add(c);
    }
    this.assignObjectives();
    this.beginRound(0);
  }

  // ---------- secret objectives ----------
  private assignObjectives(): void {
    // Five objective types, two copies each, dealt at random to the ten seats.
    const deck: ObjectiveKey[] = [];
    for (const o of OBJECTIVES) deck.push(o.key, o.key);
    const dealt = this.rng.shuffle(deck);
    this.players.forEach((p, i) => { p.objective = dealt[i]; });
    // Protectors get a secret ward. Wards are distinct when possible.
    const usedWards = new Set<string>();
    for (const p of this.players) {
      if (p.objective !== 'protector') continue;
      const others = this.players.filter((o) => o.id !== p.id);
      const preferred = others.filter((o) => !usedWards.has(o.id));
      const ward = this.rng.pick(preferred.length > 0 ? preferred : others);
      p.ward = ward.id;
      usedWards.add(ward.id);
    }
  }

  private completeObjective(p: PlayerState): void {
    if (!p.objectiveDone) p.objectiveDone = true;
  }

  // ---------- getters ----------
  getPlayer(id: string): PlayerState | undefined { return this.byId.get(id); }
  active(): PlayerState[] { return this.players.filter((p) => !p.eliminated); }
  getPairs(): PairInfo[] { return this.pairs.slice(); }
  getRoundNumber(): number { return this.roundIndex + 1; }
  getRoundTitle(): string { return ROUND_SEQUENCE[this.roundIndex]?.title ?? 'RESULTS'; }
  getPool(): number { return this.pool; }
  getTraitorId(): string | null { return this.traitorId; }

  getRebidPower(playerId: string): AuctionPower | null {
    if (this.step !== 'rebid' || !this.rebidCtx) return null;
    return this.rebidCtx.powerOf.get(playerId) ?? null;
  }

  inputKind(): InputKind | null {
    if (this.step === 'action') {
      switch (this.roundKind) {
        case 'greed': return 'greed';
        case 'betrayal': return 'betrayal';
        case 'sacrifice': return 'sacrifice';
        case 'auction': return 'auction';
        default: return null;
      }
    }
    if (this.step === 'voting') {
      if (this.roundKind === 'democracy') return 'vote2';
      if (this.roundKind === 'finalJudgment' || this.roundKind === 'traitor') return 'vote1';
      return null;
    }
    if (this.step === 'runoff') return 'runoff';
    if (this.step === 'rebid') return 'rebid';
    if (this.step === 'decision' && this.roundKind === 'finalBetrayal') return 'final';
    return null;
  }

  requiredPlayers(): string[] {
    if (this.step === 'rebid') return this.rebidCtx ? this.rebidCtx.tiedIds.slice() : [];
    if (this.step === 'action' || this.step === 'voting' || this.step === 'runoff' || this.step === 'decision') {
      return this.active().map((p) => p.id);
    }
    return [];
  }

  partnerOf(playerId: string): string | null {
    if (this.roundKind === 'betrayal') {
      const pair = this.pairs.find((p) => p.a === playerId || p.b === playerId);
      if (pair) return pair.a === playerId ? pair.b : pair.a;
    }
    if (this.roundKind === 'finalBetrayal') {
      const p = this.byId.get(playerId);
      if (p && p.finalist && !p.eliminated) return this.active().find((x) => x.id !== playerId)?.id ?? null;
    }
    return null;
  }

  phaseKey(): string { return `${this.roundIndex}:${this.step}`; }
  getRoundKind(): RoundKind { return this.roundKind; }
  getTiedIds(): string[] {
    if (this.step === 'runoff' && this.runoffCtx) return this.runoffCtx.candidates.slice();
    if (this.step === 'rebid' && this.rebidCtx) return this.rebidCtx.tiedIds.slice();
    return [];
  }

  setConnected(playerId: string, connected: boolean): void {
    const p = this.byId.get(playerId);
    if (!p || p.isBot) return;
    if (p.connected !== connected) {
      p.connected = connected;
      this.version++;
    }
  }

  checkInvariant(): boolean {
    const total = this.pool + this.burned + this.players.reduce((s, p) => s + p.secured + p.bonus, 0);
    return total === STARTING_POOL + this.minted
      && this.pool >= 0
      && this.burned >= 0
      && this.minted >= 0
      && this.players.every((p) => p.secured >= 0 && p.bonus >= 0 && Number.isInteger(p.secured) && Number.isInteger(p.bonus));
  }

  // ---------- economy ----------
  private payFromPool(playerId: string, amount: number, type: LedgerEntry['type'], note: string): void {
    if (amount <= 0) return;
    const p = this.byId.get(playerId)!;
    this.pool -= amount;
    p.secured += amount;
    this.ledger.push({ round: this.getRoundNumber(), type, playerId, amount, note });
  }

  private burnFromPool(amount: number, note: string): number {
    const amt = Math.min(Math.max(0, amount), this.pool);
    if (amt <= 0) return 0;
    this.pool -= amt;
    this.burned += amt;
    this.ledger.push({ round: this.getRoundNumber(), type: 'burn', playerId: null, amount: amt, note });
    return amt;
  }

  private mintToPool(amount: number, note: string): void {
    if (amount <= 0) return;
    this.pool += amount;
    this.minted += amount;
    this.ledger.push({ round: this.getRoundNumber(), type: 'mint', playerId: null, amount, note });
  }

  // ---------- phase control ----------
  private setPhase(step: Step, durationMs: number): void {
    this.step = step;
    this.phaseStartedAt = this.now;
    this.deadline = this.now + durationMs;
    this.version++;
  }

  private setReveal(reveal: RevealData, durationMs: number): void {
    this.reveal = reveal;
    this.history.push({ roundNumber: this.getRoundNumber(), kind: this.roundKind, title: this.getRoundTitle(), reveal });
    this.actions.clear();
    this.step = 'reveal';
    this.phaseStartedAt = this.now;
    this.deadline = this.now + durationMs;
    this.version++;
  }

  private addTimeline(round: string, title: string, text: string): void {
    this.timeline.push({ round, title, text });
  }

  private beginRound(index: number): void {
    this.roundIndex = index;
    this.roundKind = ROUND_SEQUENCE[index].kind;
    this.actions.clear();
    this.reveal = null;
    this.pairs = [];
    this.runoffCtx = null;
    this.rebidCtx = null;
    this.traitorId = null;
    this.winnerId = null;

    const active = this.active();
    if (this.roundKind === 'betrayal') {
      const order = this.rng.shuffle(active.map((p) => p.id));
      for (let i = 0; i + 1 < order.length; i += 2) {
        this.pairs.push({ a: order[i], b: order[i + 1] });
      }
    }
    if (this.roundKind === 'traitor') {
      this.traitorId = this.rng.pick(active.map((p) => p.id));
    }
    if (this.roundKind === 'finalBetrayal') {
      for (const p of this.players) p.immunity = false;
      // The Billionaire objective is judged at the moment the finale begins.
      for (const p of this.players) {
        if (p.objective === 'billionaire' && p.secured >= OBJECTIVE_BILLIONAIRE_TARGET) this.completeObjective(p);
      }
    }
    this.setPhase('intro', this.durations.intro);
  }

  private onIntroEnd(): void {
    const d = this.durations;
    switch (this.roundKind) {
      case 'greed': this.setPhase('action', d.greed); break;
      case 'betrayal': this.setPhase('action', d.betrayal); break;
      case 'sacrifice': this.setPhase('discussion', d.discussion); break;
      case 'auction': this.setPhase('action', d.auction); break;
      case 'democracy': this.setPhase('discussion', d.discussion); break;
      case 'traitor': this.setPhase('discussion', d.discussion); break;
      case 'finalJudgment': this.setPhase('voting', d.voting); break;
      case 'finalBetrayal': this.setPhase('discussion', d.finalNegotiate); break;
    }
  }

  // ---------- input ----------
  private validateAction(player: PlayerState, ik: InputKind, raw: unknown): { ok: true; value: ActionValue } | { ok: false; error: string } {
    const fail = (error: string) => ({ ok: false as const, error });
    switch (ik) {
      case 'greed':
        if (typeof raw !== 'number' || !(GREED_OPTIONS as readonly number[]).includes(raw)) return fail('invalid_option');
        return { ok: true, value: raw };
      case 'betrayal':
        if (raw !== 'share' && raw !== 'steal') return fail('invalid_option');
        return { ok: true, value: raw };
      case 'sacrifice':
        if (raw !== 'volunteer' && raw !== 'stay') return fail('invalid_option');
        return { ok: true, value: raw };
      case 'final':
        if (raw !== 'split' && raw !== 'steal') return fail('invalid_option');
        return { ok: true, value: raw };
      case 'auction':
      case 'rebid': {
        if (ik === 'rebid' && (!this.rebidCtx || !this.rebidCtx.tiedIds.includes(player.id))) return fail('not_eligible');
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('invalid_bid');
        const obj = raw as { power?: unknown; amount?: unknown };
        if (obj.power !== 'immunity' && obj.power !== 'spy' && obj.power !== 'double') return fail('invalid_power');
        if (typeof obj.amount !== 'number' || !Number.isInteger(obj.amount) || obj.amount < 0 || obj.amount > player.secured) return fail('invalid_bid');
        if (ik === 'rebid' && this.rebidCtx!.powerOf.get(player.id) !== obj.power) return fail('invalid_power');
        return { ok: true, value: { power: obj.power, amount: obj.amount } };
      }
      case 'vote2': {
        if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== 'string' || typeof raw[1] !== 'string') return fail('invalid_vote');
        const [a, b] = raw as string[];
        const activeIds = new Set(this.active().map((p) => p.id));
        if (a === b || a === player.id || b === player.id || !activeIds.has(a) || !activeIds.has(b)) return fail('invalid_vote');
        return { ok: true, value: [a, b] };
      }
      case 'vote1': {
        if (typeof raw !== 'string' || raw === player.id) return fail('invalid_vote');
        const active = this.active();
        if (!active.some((p) => p.id === raw)) return fail('invalid_vote');
        const immune = active.find((p) => p.immunity);
        if (this.roundKind === 'finalJudgment' && immune && raw === immune.id) return fail('invalid_vote');
        return { ok: true, value: raw };
      }
      case 'runoff': {
        if (typeof raw !== 'string' || raw === player.id) return fail('invalid_vote');
        const ctx = this.runoffCtx;
        if (!ctx || !ctx.candidates.includes(raw)) return fail('invalid_vote');
        return { ok: true, value: raw };
      }
    }
  }

  private sameAction(a: ActionValue, b: unknown): boolean {
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
    if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && !Array.isArray(b)) {
      const x = a as AuctionBidAction;
      const y = b as { power?: unknown; amount?: unknown };
      return x.power === y.power && x.amount === y.amount;
    }
    return a === b;
  }

  submit(playerId: string, raw: unknown, now: number): SubmitResult {
    this.now = now;
    const player = this.byId.get(playerId);
    if (!player) return { ok: false, error: 'not_in_match' };
    if (player.eliminated) return { ok: false, error: 'eliminated' };
    const ik = this.inputKind();
    if (!ik) return { ok: false, error: 'phase_closed' };
    if (this.step === 'rebid' && (!this.rebidCtx || !this.rebidCtx.tiedIds.includes(playerId))) {
      return { ok: false, error: 'not_eligible' };
    }
    if (now > this.deadline) return { ok: false, error: 'deadline' };
    if (this.actions.has(playerId)) {
      const prev = this.actions.get(playerId)!;
      if (this.sameAction(prev, raw)) return { ok: true, duplicate: true };
      return { ok: false, error: 'already_submitted' };
    }
    const check = this.validateAction(player, ik, raw);
    if (!check.ok) return check;
    this.actions.set(playerId, check.value);
    const req = this.requiredPlayers();
    if (req.length > 0 && req.every((id) => this.actions.has(id))) {
      this.deadline = Math.min(this.deadline, now + this.earlyGrace);
    }
    this.version++;
    return { ok: true };
  }

  // ---------- tick ----------
  tick(now: number): boolean {
    this.now = now;
    if (this.step === 'results') return false;
    if (now < this.deadline) return false;

    switch (this.step) {
      case 'intro': this.onIntroEnd(); break;
      case 'action':
        if (this.roundKind === 'greed') this.resolveGreed();
        else if (this.roundKind === 'betrayal') this.resolveBetrayal();
        else if (this.roundKind === 'sacrifice') this.resolveSacrifice();
        else if (this.roundKind === 'auction') this.resolveAuction();
        break;
      case 'discussion':
        if (this.roundKind === 'democracy') this.setPhase('voting', this.durations.voting);
        else if (this.roundKind === 'traitor') this.setPhase('voting', this.durations.voting);
        else if (this.roundKind === 'sacrifice') this.setPhase('action', this.durations.sacrifice);
        else if (this.roundKind === 'finalBetrayal') this.setPhase('decision', this.durations.finalDecision);
        break;
      case 'voting':
        if (this.roundKind === 'democracy') this.resolveDemocracyVoting();
        else if (this.roundKind === 'traitor') this.resolveTraitorVoting();
        else if (this.roundKind === 'finalJudgment') this.resolveFinalJudgmentVoting();
        break;
      case 'runoff': this.resolveRunoff(); break;
      case 'rebid': this.resolveRebid(); break;
      case 'decision': this.resolveFinalDecision(); break;
      case 'reveal':
        if (this.roundIndex >= ROUND_SEQUENCE.length - 1) this.finishResults();
        else this.beginRound(this.roundIndex + 1);
        break;
    }
    return true;
  }

  // ---------- tie / boundary helpers ----------
  private boundary(ids: string[], counts: Record<string, number>, seats: number): BoundaryResult {
    const levels = [...new Set(ids.map((id) => counts[id] || 0))].sort((a, b) => b - a);
    const chosen: string[] = [];
    for (const lvl of levels) {
      const group = ids.filter((id) => (counts[id] || 0) === lvl);
      if (chosen.length + group.length <= seats) {
        chosen.push(...group);
        if (chosen.length === seats) break;
      } else {
        const need = seats - chosen.length;
        if (lvl <= 0) {
          const shuffled = this.rng.shuffle(group);
          return { chosen, tied: group, need, direct: shuffled.slice(0, need), random: true };
        }
        return { chosen, tied: group, need, direct: null, random: false };
      }
    }
    return { chosen, tied: [], need: 0, direct: null, random: false };
  }

  // ---------- round resolvers ----------
  private resolveGreed(): void {
    const active = this.active();
    const picks = active.map((p) => {
      const v = this.actions.get(p.id);
      const amount = typeof v === 'number' && (GREED_OPTIONS as readonly number[]).includes(v) ? v : 0;
      return { id: p.id, amount };
    });
    const total = picks.reduce((s, p) => s + p.amount, 0);
    const success = total <= GREED_LIMIT;
    if (success) {
      for (const pick of picks) {
        if (pick.amount > 0) this.payFromPool(pick.id, pick.amount, 'withdrawal', 'Greed withdrawal');
      }
    }
    const reveal: GreedReveal = { kind: 'greed', picks, total, limit: GREED_LIMIT, success };
    this.addTimeline('ROUND 1 · GREED', success ? 'The deal held' : 'Greed destroyed the deal', success
      ? `The table withdrew $${total.toLocaleString('en-US')} — under the $300,000 limit. Everyone got paid.`
      : `The table tried to withdraw $${total.toLocaleString('en-US')} against a $300,000 limit. Nobody received anything.`);
    this.setReveal(reveal, this.durations.reveal);
  }

  private resolveBetrayal(): void {
    const results: BetrayalReveal['pairs'] = [];
    for (const pair of this.pairs) {
      const a = this.byId.get(pair.a)!;
      const b = this.byId.get(pair.b)!;
      const aChoice = this.actions.get(a.id) === 'steal' ? 'steal' : 'share';
      const bChoice = this.actions.get(b.id) === 'steal' ? 'steal' : 'share';
      let aGain = 0, bGain = 0;
      if (aChoice === 'share' && bChoice === 'share') {
        aGain = 25_000; bGain = 25_000;
        a.cooperative++; b.cooperative++;
      } else if (aChoice === 'steal' && bChoice === 'share') {
        aGain = 50_000;
        a.betrayals++; a.betrayalsSucceeded++; b.betrayedBy.push(a.id);
      } else if (aChoice === 'share' && bChoice === 'steal') {
        bGain = 50_000;
        b.betrayals++; b.betrayalsSucceeded++; a.betrayedBy.push(b.id);
      } else {
        a.betrayals++; b.betrayals++;
      }
      if (aGain > 0) this.payFromPool(a.id, aGain, 'payout', 'Betrayal pair payout');
      if (bGain > 0) this.payFromPool(b.id, bGain, 'payout', 'Betrayal pair payout');
      results.push({ a: a.id, b: b.id, aChoice, bChoice, aGain, bGain });
    }
    const steals = results.filter((r) => r.aChoice === 'steal' || r.bChoice === 'steal').length;
    this.addTimeline('ROUND 2 · BETRAYAL', steals > 0 ? 'Trust was broken' : 'Everyone shared', steals > 0
      ? `${steals} of 5 pairs saw a STEAL. The stealers took $50,000 each.`
      : 'All five pairs chose SHARE and split $50,000 each pair.');
    const reveal: BetrayalReveal = { kind: 'betrayal', pairs: results };
    this.setReveal(reveal, this.durations.reveal);
  }

  // Round 4 — one secret Traitor tries to push three votes onto one innocent player.
  private resolveTraitorVoting(): void {
    const active = this.active();
    const traitor = this.byId.get(this.traitorId ?? '') ?? null;
    const ballots: Vote1Ballot[] = active.map((p) => {
      const v = this.actions.get(p.id);
      return { voter: p.id, target: typeof v === 'string' ? v : null };
    });
    const counts: Record<string, number> = {};
    for (const p of active) counts[p.id] = 0;
    for (const b of ballots) if (b.target && b.target in counts) counts[b.target]++;
    // Innocent votes: only ballots from players other than the Traitor count.
    let accusedId: string | null = null;
    let accusedVotes = 0;
    if (traitor) {
      for (const p of active) {
        if (p.id === traitor.id) continue;
        const v = ballots.filter((b) => b.voter !== traitor.id && b.target === p.id).length;
        if (v > accusedVotes) { accusedVotes = v; accusedId = p.id; }
      }
    }
    const success = !!traitor && accusedVotes >= TRAITOR_VOTES_NEEDED;
    let bonus = 0;
    if (success && traitor) {
      bonus = Math.min(TRAITOR_BONUS, this.pool);
      this.payFromPool(traitor.id, bonus, 'payout', 'Traitor bonus');
    }
    const reveal: TraitorReveal = {
      kind: 'traitor', traitorId: traitor ? traitor.id : '', ballots, counts,
      accusedId, accusedVotes, threshold: TRAITOR_VOTES_NEEDED, success, bonus,
    };
    const tName = traitor ? traitor.name : 'The Traitor';
    const accused = accusedId ? this.byId.get(accusedId) : null;
    const title = success ? `${tName} played the table` : `The table saw through ${tName}`;
    let text: string;
    if (!traitor) text = 'No Traitor was chosen.';
    else if (success) text = `${tName} was the Traitor. ${accusedVotes} players voted for innocent ${accused?.name ?? '?'}, so ${tName} took $${bonus.toLocaleString('en-US')} from the prize pool.`;
    else if (accused) text = `${tName} was the Traitor, but only ${accusedVotes} players voted for one innocent player (${accused.name}). ${TRAITOR_VOTES_NEEDED} were needed, so no bonus was paid.`;
    else text = `${tName} was the Traitor, but no innocent player got enough votes. No bonus was paid.`;
    this.addTimeline('ROUND 4 · THE TRAITOR', title, text);
    this.setReveal(reveal, this.durations.reveal);
  }

  // Round 6 — one volunteer may leave; the pool gains $250,000. No volunteer: $100,000 burns.
  private resolveSacrifice(): void {
    const active = this.active();
    const roundNumber = this.getRoundNumber();
    const volunteers = active.filter((p) => this.actions.get(p.id) === 'volunteer').map((p) => p.id);
    let chosen: string | null = null;
    let burned = 0;
    let success = false;
    const random = volunteers.length > 1;
    if (volunteers.length > 0) {
      chosen = volunteers.length === 1 ? volunteers[0] : this.rng.pick(volunteers);
      const p = this.byId.get(chosen)!;
      p.eliminated = true;
      p.eliminatedRound = roundNumber;
      p.immunity = false;
      this.mintToPool(SACRIFICE_GRANT, 'Sacrifice grant added to the prize pool');
      success = true;
    } else {
      burned = this.burnFromPool(SACRIFICE_BURN, 'No volunteer — the vault lost $100,000');
    }
    const reveal: SacrificeReveal = {
      kind: 'sacrifice', volunteers, chosen, success, grant: success ? SACRIFICE_GRANT : 0, burned, random,
    };
    const cName = chosen ? this.byId.get(chosen)!.name : null;
    if (success && cName) {
      this.addTimeline('ROUND 6 · THE SACRIFICE', `${cName} sacrificed themselves`, random
        ? `${volunteers.map((id) => this.byId.get(id)!.name).join(' and ')} volunteered. The server drew ${cName} at random. $250,000 was added to the prize pool.`
        : `${cName} left the game. $250,000 was added to the prize pool.`);
    } else {
      this.addTimeline('ROUND 6 · THE SACRIFICE', 'Nobody volunteered', `No player left the game. $${burned.toLocaleString('en-US')} burned from the prize pool.`);
    }
    this.setReveal(reveal, this.durations.reveal);
  }

  private validBid(player: PlayerState, raw: unknown): number {
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= player.secured ? raw : 0;
  }

  private bidAmountOf(pid: string): number {
    const v = this.actions.get(pid);
    if (v && typeof v === 'object' && !Array.isArray(v)) return this.validBid(this.byId.get(pid)!, (v as AuctionBidAction).amount);
    return 0;
  }

  private resolveAuction(): void {
    const active = this.active();
    const bids = active.map((p) => {
      const v = this.actions.get(p.id);
      const b = v && typeof v === 'object' && !Array.isArray(v) ? (v as AuctionBidAction) : null;
      const power: AuctionPower = b && AUCTION_POWERS.includes(b.power) ? b.power : 'immunity';
      return { id: p.id, power, amount: b ? this.validBid(p, b.amount) : 0 };
    });
    const winners: Partial<Record<AuctionPower, AuctionWinner | null>> = {};
    const ties: { power: AuctionPower; tied: string[] }[] = [];
    for (const power of AUCTION_POWERS) {
      const group = bids.filter((b) => b.power === power && b.amount > 0);
      if (group.length === 0) { winners[power] = null; continue; }
      const max = Math.max(...group.map((b) => b.amount));
      const top = group.filter((b) => b.amount === max).map((b) => b.id);
      if (top.length === 1) winners[power] = { id: top[0], amount: max };
      else { winners[power] = null; ties.push({ power, tied: top }); }
    }
    if (ties.length > 0) {
      this.rebidCtx = {
        ties,
        tiedIds: ties.flatMap((t) => t.tied),
        powerOf: new Map(ties.flatMap((t) => t.tied.map((id) => [id, t.power] as [string, AuctionPower]))),
        originalBids: bids,
        winners,
      };
      this.actions.clear();
      this.setPhase('rebid', this.durations.auctionRebid);
      return;
    }
    this.finishAuction(bids, winners, null);
  }

  private resolveRebid(): void {
    const ctx = this.rebidCtx;
    if (!ctx) { this.setPhase('reveal', this.durations.reveal); return; }
    const rebidInfo: AuctionRebidInfo[] = [];
    for (const tie of ctx.ties) {
      const rebids = tie.tied.map((id) => ({ id, amount: this.bidAmountOf(id) }));
      const max = Math.max(0, ...rebids.map((b) => b.amount));
      if (max <= 0) {
        ctx.winners[tie.power] = null;
        rebidInfo.push({ power: tie.power, candidates: tie.tied.slice(), bids: rebids, random: false });
        continue;
      }
      const top = rebids.filter((b) => b.amount === max).map((b) => b.id);
      let winnerId: string;
      let random = false;
      if (top.length === 1) winnerId = top[0];
      else { winnerId = this.rng.pick(top); random = true; }
      ctx.winners[tie.power] = { id: winnerId, amount: max };
      rebidInfo.push({ power: tie.power, candidates: tie.tied.slice(), bids: rebids, random });
    }
    this.finishAuction(ctx.originalBids, ctx.winners, rebidInfo);
  }

  private awardPower(playerId: string, power: AuctionPower, amount: number): void {
    const p = this.byId.get(playerId)!;
    this.pool += amount;
    p.secured -= amount;
    if (power === 'immunity') p.immunity = true;
    else if (power === 'double') p.powerDouble = true;
    this.ledger.push({
      round: this.getRoundNumber(), type: 'auction_payment', playerId, amount,
      note: `Auction winning bid returned to pool (${power})`,
    });
  }

  private finishAuction(
    bids: AuctionReveal['bids'],
    winners: Partial<Record<AuctionPower, AuctionWinner | null>>,
    rebid: AuctionReveal['rebid'],
  ): void {
    const active = this.active();
    const won: { power: AuctionPower; winner: string; amount: number }[] = [];
    for (const power of AUCTION_POWERS) {
      const w = winners[power] ?? null;
      if (!w) continue;
      this.awardPower(w.id, power, w.amount);
      won.push({ power, winner: w.id, amount: w.amount });
      if (power === 'spy') {
        const others = active.filter((p) => p.id !== w.id);
        if (others.length > 0) this.byId.get(w.id)!.spyTarget = this.rng.pick(others).id;
      }
    }
    const powers = AUCTION_POWERS.map((power) => {
      const w = winners[power] ?? null;
      return { power, winner: w ? w.id : null, winningBid: w ? w.amount : 0 };
    });
    const reveal: AuctionReveal = { kind: 'auction', bids, powers, rebid };
    if (won.length === 0) {
      this.addTimeline('ROUND 8 · THE AUCTION', 'No power was sold', 'Every bid was $0. Nobody received a power.');
    } else {
      const names = { immunity: 'Immunity', spy: 'Spy', double: 'Double Vote' } as const;
      const parts = won.map((w) => `${this.byId.get(w.winner)!.name} won ${names[w.power]} for $${w.amount.toLocaleString('en-US')}`);
      const unsold = AUCTION_POWERS.filter((p) => !powers.find((x) => x.power === p && x.winner));
      let text = `${parts.join(' · ')}.`;
      if (unsold.length > 0) text += ` Unsold: ${unsold.map((p) => names[p]).join(', ')}.`;
      text += ' Losing bidders paid nothing.';
      this.addTimeline('ROUND 8 · THE AUCTION', 'The powers were sold', text);
    }
    this.setReveal(reveal, this.durations.reveal);
  }

  // Flags the Manipulator objective. Called before any runoff, with the full Democracy tally.
  private noteManipulator(ballots: Vote2Ballot[], counts: Record<string, number>): void {
    for (const b of ballots) {
      const p = this.byId.get(b.voter);
      if (!p || p.objective !== 'manipulator') continue;
      for (const t of b.targets) {
        // counts[t] includes this player's own vote for t; three OTHER voters must match it.
        if ((counts[t] || 0) - 1 >= OBJECTIVE_MANIPULATOR_NEEDED) this.completeObjective(p);
      }
    }
  }

  private resolveDemocracyVoting(): void {
    const active = this.active();
    const ballots: Vote2Ballot[] = active.map((p) => {
      const v = this.actions.get(p.id);
      return { voter: p.id, targets: Array.isArray(v) ? (v as string[]) : [] };
    });
    const counts: Record<string, number> = {};
    for (const p of active) counts[p.id] = 0;
    for (const b of ballots) {
      for (const t of b.targets) {
        if (t in counts) {
          counts[t]++;
          this.byId.get(t)!.votesReceived++;
        }
      }
    }
    this.noteManipulator(ballots, counts);
    // Rounds 3 and 5 eliminate two players. Round 7 always cuts the table down to four.
    const seats = this.getRoundNumber() === 7 ? Math.max(1, active.length - 4) : 2;
    const ids = active.map((p) => p.id);
    const b = this.boundary(ids, counts, seats);
    if (b.need > 0 && !b.random) {
      this.runoffCtx = {
        context: 'democracy', candidates: b.tied, seats: b.need, locked: b.chosen, immuneId: null,
        initialBallots: ballots, initialCounts: counts,
      };
      this.actions.clear();
      this.setPhase('runoff', this.durations.runoff);
      return;
    }
    const eliminated = [...b.chosen, ...(b.direct ?? [])];
    this.finishDemocracy(eliminated, ballots, counts, null, b.random);
  }

  // A living Protector's unused shield can save their ward. The next most-voted active
  // player (random among ties) takes the eliminated seat instead.
  private applyProtectorShields(
    eliminatedIds: string[],
    counts: Record<string, number>,
  ): { eliminated: string[]; saves: ProtectorSave[] } {
    const alive = this.active();
    let eliminated = eliminatedIds.slice();
    const saves: ProtectorSave[] = [];
    const savedIds = new Set<string>();
    for (const wardId of eliminatedIds) {
      // The Protector must survive the round to use the shield.
      const protector = alive.find((p) => p.objective === 'protector' && p.ward === wardId && !p.eliminated && !p.shieldUsed && !eliminatedIds.includes(p.id));
      if (!protector) continue;
      protector.shieldUsed = true;
      this.completeObjective(protector);
      eliminated = eliminated.filter((id) => id !== wardId);
      savedIds.add(wardId);
      const candidates = alive.filter((p) => !eliminated.includes(p.id) && !savedIds.has(p.id));
      let replacementId: string | null = null;
      if (candidates.length > 0) {
        const topCount = Math.max(...candidates.map((p) => counts[p.id] || 0));
        const tied = candidates.filter((p) => (counts[p.id] || 0) === topCount);
        const replacement = tied.length === 1 ? tied[0] : this.rng.pick(tied);
        eliminated.push(replacement.id);
        replacementId = replacement.id;
      }
      saves.push({ protectorId: protector.id, wardId, replacementId });
    }
    return { eliminated, saves };
  }

  private finishDemocracy(
    eliminatedIds: string[],
    ballots: Vote2Ballot[],
    counts: Record<string, number>,
    runoff: RunoffInfo | null,
    random: boolean,
  ): void {
    const roundNumber = this.getRoundNumber();
    const shielded = this.applyProtectorShields(eliminatedIds, counts);
    const finalEliminated = shielded.eliminated;
    for (const id of finalEliminated) {
      const p = this.byId.get(id)!;
      p.eliminated = true;
      p.eliminatedRound = roundNumber;
      p.immunity = false;
    }
    const reveal: DemocracyReveal = {
      kind: 'democracy', ballots, counts, eliminated: finalEliminated, runoff, saves: shielded.saves,
    };
    const names = finalEliminated.map((id) => this.byId.get(id)!.name).join(' and ');
    const one = finalEliminated.length === 1;
    let text: string;
    if (runoff) text = `After a tied vote and a runoff, ${names} ${one ? 'was' : 'were'} eliminated.`;
    else if (random) text = `With no clear majority, random selection eliminated ${names}.`;
    else text = `${names} received the most votes and ${one ? 'was' : 'were'} eliminated.`;
    for (const s of shielded.saves) {
      const protector = this.byId.get(s.protectorId)!;
      const ward = this.byId.get(s.wardId)!;
      text += ` A secret Protector shield (${protector.name}) saved ${ward.name}.`;
      if (s.replacementId) text += ` ${this.byId.get(s.replacementId)!.name} was eliminated instead.`;
    }
    this.addTimeline(`ROUND ${roundNumber} · DEMOCRACY`, 'The table voted', text);
    this.setReveal(reveal, this.durations.reveal);
  }

  private resolveFinalJudgmentVoting(): void {
    const active = this.active();
    const immune = active.find((p) => p.immunity) || null;
    const immuneId = immune ? immune.id : null;
    const eligible = active.filter((p) => p.id !== immuneId).map((p) => p.id);
    const ballots: Vote1Ballot[] = active.map((p) => {
      const v = this.actions.get(p.id);
      return { voter: p.id, target: typeof v === 'string' ? v : null };
    });
    const counts: Record<string, number> = {};
    for (const id of eligible) counts[id] = 0;
    for (const b of ballots) {
      if (b.target && b.target in counts) {
        counts[b.target] += this.byId.get(b.voter)?.powerDouble ? 2 : 1;
        this.byId.get(b.target)!.votesReceived++;
      }
    }
    const seats = immuneId ? 1 : 2;
    const b = this.boundary(eligible, counts, seats);
    if (b.need > 0 && !b.random) {
      this.runoffCtx = {
        context: 'finalJudgment', candidates: b.tied, seats: b.need,
        locked: immuneId ? [immuneId, ...b.chosen] : b.chosen, immuneId,
        initialBallots: ballots, initialCounts: counts,
      };
      this.actions.clear();
      this.setPhase('runoff', this.durations.runoff);
      return;
    }
    const chosen = [...b.chosen, ...(b.direct ?? [])];
    const finalists = immuneId ? [immuneId, ...chosen] : chosen;
    this.finishFinalJudgment(finalists, ballots, counts, immuneId, null, b.random);
  }

  private finishFinalJudgment(
    finalists: string[],
    ballots: Vote1Ballot[],
    counts: Record<string, number>,
    immuneId: string | null,
    runoff: RunoffInfo | null,
    random: boolean,
  ): void {
    const active = this.active();
    const roundNumber = this.getRoundNumber();
    const set = new Set(finalists);
    const eliminated: string[] = [];
    for (const p of active) {
      if (set.has(p.id)) p.finalist = true;
      else {
        p.eliminated = true;
        p.eliminatedRound = roundNumber;
        p.immunity = false;
        eliminated.push(p.id);
      }
    }
    const reveal: FinalJudgmentReveal = {
      kind: 'finalJudgment', immuneId, ballots, counts, runoff, finalists, eliminated, random,
    };
    const names = finalists.map((id) => this.byId.get(id)!.name).join(' and ');
    this.addTimeline(`ROUND ${roundNumber} · FINAL JUDGMENT`, 'The final two are set', runoff
      ? `After a tied vote and a runoff, ${names} qualified for the final.`
      : random
        ? `Random selection broke the tie. ${names} qualified for the final.`
        : `${names} qualified for the final.`);
    this.setReveal(reveal, this.durations.reveal);
  }

  private resolveRunoff(): void {
    const ctx = this.runoffCtx;
    if (!ctx) { this.setPhase('reveal', this.durations.reveal); return; }
    const active = this.active();
    const ballots: Vote1Ballot[] = active.map((p) => {
      const v = this.actions.get(p.id);
      return { voter: p.id, target: typeof v === 'string' && ctx.candidates.includes(v) ? v : null };
    });
    const counts: Record<string, number> = {};
    for (const c of ctx.candidates) counts[c] = 0;
    for (const b of ballots) {
      if (b.target) {
        const double = ctx.context === 'finalJudgment' && !!this.byId.get(b.voter)?.powerDouble;
        counts[b.target] += double ? 2 : 1;
        this.byId.get(b.target)!.votesReceived++;
      }
    }
    const b = this.boundary(ctx.candidates, counts, ctx.seats);
    let random = b.random;
    const selected = [...b.chosen];
    if (b.need > 0) {
      if (b.direct) selected.push(...b.direct);
      else {
        selected.push(...this.rng.shuffle(b.tied).slice(0, b.need));
        random = true;
      }
    }
    const info: RunoffInfo = {
      context: ctx.context, candidates: ctx.candidates, ballots, counts, random, locked: ctx.locked, selected,
    };
    if (ctx.context === 'democracy') {
      const eliminated = [...ctx.locked, ...selected];
      this.finishDemocracy(eliminated, ctx.initialBallots as Vote2Ballot[], ctx.initialCounts, info, false);
    } else {
      const finalists = [...ctx.locked, ...selected];
      this.finishFinalJudgment(finalists, ctx.initialBallots as Vote1Ballot[], ctx.initialCounts, ctx.immuneId, info, false);
    }
  }

  private resolveFinalDecision(): void {
    const finalists = this.active();
    if (finalists.length !== 2) {
      // Defensive: should never happen, but never deadlock.
      this.finishResults();
      return;
    }
    const [a, b] = finalists;
    const aChoice = (this.actions.get(a.id) === 'steal' ? 'steal' : 'split') as 'split' | 'steal';
    const bChoice = (this.actions.get(b.id) === 'steal' ? 'steal' : 'split') as 'split' | 'steal';
    const poolBefore = this.pool;
    const payouts: Record<string, number> = { [a.id]: 0, [b.id]: 0 };
    let burnedNow = 0;
    let remainderTo: string | null = null;

    if (aChoice === 'split' && bChoice === 'split') {
      const half = Math.floor(poolBefore / 2);
      const remainder = poolBefore - half * 2;
      payouts[a.id] = half;
      payouts[b.id] = half;
      if (remainder > 0) {
        let rId: string;
        if (a.secured < b.secured) rId = a.id;
        else if (b.secured < a.secured) rId = b.id;
        else rId = this.rng.pick([a.id, b.id]);
        payouts[rId] += remainder;
        remainderTo = rId;
        this.ledger.push({ round: this.getRoundNumber(), type: 'remainder', playerId: rId, amount: remainder, note: 'Odd remainder to lower secured balance' });
      }
      a.cooperative++;
      b.cooperative++;
      this.pool = 0;
      a.secured += payouts[a.id];
      b.secured += payouts[b.id];
      this.ledger.push({ round: this.getRoundNumber(), type: 'payout', playerId: a.id, amount: payouts[a.id], note: 'Final split payout' });
      this.ledger.push({ round: this.getRoundNumber(), type: 'payout', playerId: b.id, amount: payouts[b.id], note: 'Final split payout' });
    } else if (aChoice === 'steal' && bChoice === 'split') {
      payouts[a.id] = poolBefore;
      a.secured += poolBefore;
      this.pool = 0;
      a.betrayals++;
      a.betrayalsSucceeded++;
      b.betrayedBy.push(a.id);
      this.ledger.push({ round: this.getRoundNumber(), type: 'payout', playerId: a.id, amount: poolBefore, note: 'Final betrayal payout' });
    } else if (aChoice === 'split' && bChoice === 'steal') {
      payouts[b.id] = poolBefore;
      b.secured += poolBefore;
      this.pool = 0;
      b.betrayals++;
      b.betrayalsSucceeded++;
      a.betrayedBy.push(b.id);
      this.ledger.push({ round: this.getRoundNumber(), type: 'payout', playerId: b.id, amount: poolBefore, note: 'Final betrayal payout' });
    } else {
      burnedNow = poolBefore;
      this.burned += poolBefore;
      this.pool = 0;
      a.betrayals++;
      b.betrayals++;
      this.ledger.push({ round: this.getRoundNumber(), type: 'burn', playerId: null, amount: poolBefore, note: 'Both finalists stole - prize burned' });
    }
    a.finalDecision = aChoice;
    b.finalDecision = bChoice;

    let winner: string;
    if (a.secured !== b.secured) winner = a.secured > b.secured ? a.id : b.id;
    else if (payouts[a.id] !== payouts[b.id]) winner = payouts[a.id] > payouts[b.id] ? a.id : b.id;
    else winner = this.rng.pick([a.id, b.id]);
    this.winnerId = winner;

    const reveal: FinalBetrayalReveal = {
      kind: 'finalBetrayal', a: a.id, b: b.id, aChoice, bChoice, poolBefore, payouts,
      burned: burnedNow, winner, remainderTo,
    };
    let text: string;
    if (aChoice === 'steal' && bChoice === 'steal') {
      text = `Both finalists chose STEAL. $${poolBefore.toLocaleString('en-US')} was burned. Nobody wins the prize pool.`;
    } else if (aChoice === 'steal') {
      text = `${a.name} chose STEAL while ${b.name} chose SPLIT. ${a.name} took the entire $${poolBefore.toLocaleString('en-US')}.`;
    } else if (bChoice === 'steal') {
      text = `${b.name} chose STEAL while ${a.name} chose SPLIT. ${b.name} took the entire $${poolBefore.toLocaleString('en-US')}.`;
    } else {
      text = `Both finalists chose SPLIT and shared the $${poolBefore.toLocaleString('en-US')} prize pool. ${this.byId.get(winner)!.name} finished as the top earner.`;
    }
    this.addTimeline('ROUND 10 · THE ULTIMATE BETRAYAL', 'The final decision', text);
    this.setReveal(reveal, this.durations.finalReveal);
  }

  // ---------- objectives & results ----------
  private scoreObjectives(): void {
    // Protector: the ward reached the final two.
    for (const p of this.players) {
      if (p.objective === 'protector' && p.ward && !p.objectiveDone) {
        const ward = this.byId.get(p.ward);
        if (ward?.finalist) this.completeObjective(p);
      }
    }
    // Double Agent: mutual SHARE in Betrayal, then helped vote that partner out.
    const allies = new Map<string, Set<string>>();
    const r2 = this.history.find((h) => h.kind === 'betrayal');
    if (r2 && r2.reveal.kind === 'betrayal') {
      for (const pair of r2.reveal.pairs) {
        if (pair.aChoice === 'share' && pair.bChoice === 'share') {
          if (!allies.has(pair.a)) allies.set(pair.a, new Set());
          if (!allies.has(pair.b)) allies.set(pair.b, new Set());
          allies.get(pair.a)!.add(pair.b);
          allies.get(pair.b)!.add(pair.a);
        }
      }
    }
    const checkAlly = (voter: string, targets: string[], out: Set<string>) => {
      const p = this.byId.get(voter);
      if (!p || p.objective !== 'double_agent' || p.objectiveDone) return;
      const set = allies.get(voter);
      if (!set) return;
      if (targets.some((t) => set.has(t) && out.has(t))) this.completeObjective(p);
    };
    for (const rec of this.history) {
      const r = rec.reveal;
      if (r.kind !== 'democracy' && r.kind !== 'finalJudgment') continue;
      const out = new Set(r.eliminated);
      for (const b of r.ballots) {
        if (r.kind === 'democracy') checkAlly(b.voter, (b as Vote2Ballot).targets, out);
        else {
          const t = (b as Vote1Ballot).target;
          checkAlly(b.voter, t ? [t] : [], out);
        }
      }
      if (r.runoff) for (const b of r.runoff.ballots) checkAlly(b.voter, b.target ? [b.target] : [], out);
    }
    // Loyalist: never chose STEAL.
    for (const p of this.players) {
      if (p.objective === 'loyalist' && p.betrayals === 0) this.completeObjective(p);
    }
    // Pay bonuses from the house (minted money). The prize pool is never touched.
    for (const p of this.players) {
      if (!p.objectiveDone) continue;
      const def = OBJECTIVE_BY_KEY[p.objective];
      p.bonus = def.reward;
      this.minted += def.reward;
      this.ledger.push({
        round: this.getRoundNumber(), type: 'objective_bonus', playerId: p.id, amount: def.reward,
        note: `Secret objective: ${def.title}`,
      });
    }
    const winners = this.players.filter((p) => p.objectiveDone);
    if (winners.length > 0) {
      const total = winners.reduce((s, p) => s + p.bonus, 0);
      this.addTimeline('SECRET OBJECTIVES', 'The hidden cards are revealed', `${winners.length} of ${this.players.length} players completed their secret objective and earned $${total.toLocaleString('en-US')} in bonus money.`);
    } else {
      this.addTimeline('SECRET OBJECTIVES', 'The hidden cards are revealed', 'Nobody completed a secret objective this match.');
    }
  }

  private finishResults(): void {
    this.scoreObjectives();
    this.results = this.computeResults(this.now);
    this.step = 'results';
    this.deadline = 0;
    this.reveal = null;
    this.version++;
  }

  private computeResults(endedAt: number): MatchResults {
    const fallbackWinner = this.players.slice().sort((x, y) => y.secured - x.secured || x.id.localeCompare(y.id))[0].id;
    const winnerId = this.winnerId ?? fallbackWinner;
    const sorted = this.players.slice().sort((x, y) => {
      if (y.secured !== x.secured) return y.secured - x.secured;
      if (x.finalist !== y.finalist) return x.finalist ? -1 : 1;
      if (x.id === winnerId) return -1;
      if (y.id === winnerId) return 1;
      return x.id.localeCompare(y.id);
    });
    const players: PlayerResult[] = sorted.map((p, i) => {
      const def = OBJECTIVE_BY_KEY[p.objective];
      const base = {
        id: p.id, name: p.name, character: p.character, isBot: p.isBot, persona: p.persona,
        rank: i + 1, secured: p.secured, bonus: p.bonus,
        objective: {
          key: p.objective, title: def.title, description: def.description, reward: def.reward,
          achieved: p.objectiveDone, wardId: p.ward, wardName: p.ward ? (this.byId.get(p.ward)?.name ?? null) : null,
        },
        roundsSurvived: p.eliminated ? (p.eliminatedRound ?? 1) : ROUND_SEQUENCE.length,
        betrayals: p.betrayals, betrayalsSucceeded: p.betrayalsSucceeded,
        betrayedBy: new Set(p.betrayedBy).size, votesReceived: p.votesReceived,
        cooperative: p.cooperative, finalist: p.finalist, finalDecision: p.finalDecision,
        eliminatedRound: p.eliminatedRound,
      };
      return {
        ...base,
        personality: classifyPlayer(base, { isWinner: p.id === winnerId, totalPlayers: this.players.length }),
      };
    });
    const lastReveal = [...this.history].reverse().find((h) => h.reveal.kind === 'finalBetrayal')?.reveal as FinalBetrayalReveal | undefined;
    const finalLine = `Final ranking: ${players[0].name} finished #1 with $${players[0].secured.toLocaleString('en-US')} secured.`;
    this.addTimeline('RESULTS', 'The vault closes', finalLine);
    const finalists = players.filter((p) => p.finalist).map((p) => p.id);
    return {
      matchId: this.id,
      mode: this.mode,
      practice: this.practice,
      ranked: this.ranked,
      durationMs: Math.max(0, endedAt - this.startedAt),
      startedAt: this.startedAt,
      endedAt,
      startingPool: STARTING_POOL,
      minted: this.minted,
      burned: this.burned,
      winnerId,
      finalists,
      finalOutcome: lastReveal ? {
        a: lastReveal.a, b: lastReveal.b, aChoice: lastReveal.aChoice, bChoice: lastReveal.bChoice,
        poolBefore: lastReveal.poolBefore, burned: lastReveal.burned,
      } : null,
      humanCount: this.players.filter((p) => !p.isBot).length,
      botCount: this.players.filter((p) => p.isBot).length,
      players,
      timeline: this.timeline.slice(),
    };
  }

  finalRivalBetrayedMe(playerId: string): boolean {
    const p = this.byId.get(playerId);
    if (!p || !p.finalist) return false;
    const active = this.active();
    if (active.length === 2) {
      const rival = active.find((x) => x.id !== playerId);
      return !!rival && p.betrayedBy.includes(rival.id);
    }
    const finalists = this.players.filter((x) => x.finalist);
    const rival = finalists.find((x) => x.id !== playerId);
    return !!rival && p.betrayedBy.includes(rival.id);
  }

  // ---------- views ----------
  viewFor(viewerId: string | null, opts?: { spectator?: boolean }): PublicState {
    const roundTitle = this.getRoundTitle();
    const active = this.active();
    const immune = active.find((p) => p.immunity) || null;

    const publicPlayers: PublicPlayer[] = this.players.map((p) => ({
      id: p.id, name: p.name, character: p.character, isBot: p.isBot, persona: p.persona,
      secured: p.secured, eliminated: p.eliminated, eliminatedRound: p.eliminatedRound,
      immunity: p.immunity, doubleVote: p.powerDouble, finalist: p.finalist, connected: p.connected,
      locked: this.actions.has(p.id),
      finalDecision: p.finalDecision,
    }));

    const pairs = this.roundKind === 'betrayal' ? this.pairs.map((p) => ({ ...p })) : [];
    let eligible: string[] = [];
    if (this.roundKind === 'finalJudgment') {
      eligible = immune ? active.filter((p) => p.id !== immune.id).map((p) => p.id) : active.map((p) => p.id);
    } else if (this.roundKind === 'traitor') {
      eligible = active.map((p) => p.id);
    }
    let tied: string[] = [];
    if (this.step === 'runoff' && this.runoffCtx) tied = this.runoffCtx.candidates.slice();
    if (this.step === 'rebid' && this.rebidCtx) tied = this.rebidCtx.tiedIds.slice();
    const rebidTies = this.step === 'rebid' && this.rebidCtx
      ? this.rebidCtx.ties.map((t) => ({ power: t.power, tied: t.tied.slice() }))
      : [];

    const round: RoundPublic = {
      kind: this.roundKind,
      step: this.step,
      roundNumber: this.getRoundNumber(),
      title: roundTitle,
      totalRounds: ROUND_SEQUENCE.length,
      pairs,
      eligible,
      tied,
      rebidTies,
      limit: this.roundKind === 'greed' ? GREED_LIMIT : null,
      immunityId: immune ? immune.id : null,
      poolBeforeAuction: null,
      activeCount: active.length,
    };

    const vp = viewerId ? this.byId.get(viewerId) : null;
    const isSpectator = opts?.spectator === true || !vp || vp.eliminated;
    let you: PrivateView | null = null;
    if (vp) {
      const ik = this.inputKind();
      let partnerId: string | null = null;
      if (this.roundKind === 'betrayal') partnerId = this.partnerOf(vp.id);
      else if (this.roundKind === 'finalBetrayal' && vp.finalist && !vp.eliminated) {
        partnerId = active.find((p) => p.id !== vp.id)?.id ?? null;
      }
      const activeInput = !vp.eliminated && ik !== null;
      const def = OBJECTIVE_BY_KEY[vp.objective];
      const privateObjective: PrivateObjective = {
        key: def.key, title: def.title, description: def.description, reward: def.reward, wardId: vp.ward,
      };
      const spyTarget = vp.spyTarget ? this.byId.get(vp.spyTarget) : undefined;
      you = {
        id: vp.id,
        active: !vp.eliminated,
        submitted: activeInput ? this.actions.has(vp.id) : false,
        choice: activeInput ? (this.actions.get(vp.id) ?? null) : null,
        partnerId,
        inputKind: activeInput ? ik : null,
        objective: privateObjective,
        role: !vp.eliminated && this.roundKind === 'traitor' && this.traitorId === vp.id ? 'traitor' : null,
        spy: spyTarget ? { playerId: spyTarget.id, objective: spyTarget.objective } : null,
        rebidPower: this.step === 'rebid' && this.rebidCtx && this.rebidCtx.tiedIds.includes(vp.id)
          ? (this.rebidCtx.powerOf.get(vp.id) ?? null)
          : null,
      };
    }

    return {
      matchId: this.id,
      mode: this.mode,
      practice: this.practice,
      ranked: this.ranked,
      version: this.version,
      serverNow: this.now,
      deadline: this.deadline,
      phaseStartedAt: this.phaseStartedAt,
      step: this.step,
      inputKind: this.inputKind(),
      players: publicPlayers,
      pool: this.pool,
      burned: this.burned,
      minted: this.minted,
      startingPool: STARTING_POOL,
      round,
      you,
      isSpectator,
      reveal: this.step === 'reveal' ? this.reveal : null,
      results: this.step === 'results' ? this.results : null,
      history: this.history.slice(),
      timeline: this.timeline.slice(),
    };
  }
}
