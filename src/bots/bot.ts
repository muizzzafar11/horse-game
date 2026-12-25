// Lightweight behavioural bots. Bots only ever read their own recipient-specific PublicState,
// exactly like a human client would. They never see hidden choices.
import type { ActionValue, AuctionPower, BotPersona, PublicState } from '../engine/types';
import type { Rng } from '../engine/rng';

interface Memory {
  betrayers: Set<string>; // players who stole against me
  publicBetrayals: Map<string, number>; // public betrayal count per player
  votedMe: Map<string, number>;
  cooperatedWithMe: Set<string>;
  richest: string | null;
}

function buildMemory(view: PublicState, selfId: string): Memory {
  const betrayers = new Set<string>();
  const publicBetrayals = new Map<string, number>();
  const votedMe = new Map<string, number>();
  const cooperatedWithMe = new Set<string>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) || 0) + 1);

  for (const rec of view.history) {
    const r = rec.reveal;
    if (r.kind === 'betrayal') {
      for (const p of r.pairs) {
        const aBad = p.aChoice !== 'share';
        const bBad = p.bChoice !== 'share';
        if (aBad) bump(publicBetrayals, p.a);
        if (bBad) bump(publicBetrayals, p.b);
        if (p.a === selfId && bBad) betrayers.add(p.b);
        if (p.b === selfId && aBad) betrayers.add(p.a);
        if (p.a === selfId && !bBad) cooperatedWithMe.add(p.b);
        if (p.b === selfId && !aBad) cooperatedWithMe.add(p.a);
      }
    } else if (r.kind === 'democracy' || r.kind === 'finalJudgment') {
      for (const b of r.ballots) {
        if (r.kind === 'democracy') {
          const targets = (b as { voter: string; targets: string[] }).targets || [];
          if (targets.includes(selfId)) bump(votedMe, b.voter);
        } else {
          const target = (b as { voter: string; target: string | null }).target;
          if (target === selfId) bump(votedMe, b.voter);
        }
      }
      if (r.runoff) {
        for (const b of r.runoff.ballots) if (b.target === selfId) bump(votedMe, b.voter);
      }
    } else if (r.kind === 'finalBetrayal') {
      if (r.a === selfId && r.bChoice === 'steal') betrayers.add(r.b);
      if (r.b === selfId && r.aChoice === 'steal') betrayers.add(r.a);
    }
  }

  const alive = view.players.filter((p) => !p.eliminated && p.id !== selfId);
  let richest: string | null = null;
  let best = -1;
  for (const p of alive) {
    if (p.secured > best) { best = p.secured; richest = p.id; }
  }
  return { betrayers, publicBetrayals, votedMe, cooperatedWithMe, richest };
}

function pickWeighted<T>(items: [T, number][], rng: Rng): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let roll = rng.next() * total;
  for (const [item, w] of items) {
    roll -= w;
    if (roll <= 0) return item;
  }
  return items[items.length - 1][0];
}

const GREED_WEIGHTS: Record<BotPersona, [number, number][]> = {
  loyal: [[0, 10], [10000, 30], [25000, 35], [50000, 20], [100000, 5]],
  aggressive: [[0, 0], [10000, 10], [25000, 25], [50000, 25], [100000, 40]],
  manipulative: [[0, 5], [10000, 20], [25000, 30], [50000, 25], [100000, 20]],
  greedy: [[0, 0], [10000, 10], [25000, 25], [50000, 35], [100000, 30]],
  cautious: [[0, 20], [10000, 30], [25000, 30], [50000, 15], [100000, 5]],
  revenge: [[0, 5], [10000, 15], [25000, 30], [50000, 30], [100000, 20]],
  random: [[0, 20], [10000, 20], [25000, 20], [50000, 20], [100000, 20]],
  strategic: [[0, 10], [10000, 20], [25000, 50], [50000, 15], [100000, 5]],
  diplomatic: [[0, 10], [10000, 35], [25000, 35], [50000, 15], [100000, 5]],
  opportunistic: [[0, 5], [10000, 10], [25000, 30], [50000, 35], [100000, 20]],
};

function stealChance(persona: BotPersona, partnerBetrayedMe: boolean, partnerPublicBetrays: number, final: boolean): number {
  const base: Record<BotPersona, number> = final
    ? { loyal: 0.05, aggressive: 0.70, manipulative: 0.75, greedy: 0.65, cautious: 0.18, revenge: 0.30, random: 0.5, strategic: 0.35, diplomatic: 0.06, opportunistic: 0.60 }
    : { loyal: 0.05, aggressive: 0.62, manipulative: 0.58, greedy: 0.48, cautious: 0.14, revenge: 0.32, random: 0.45, strategic: 0.30, diplomatic: 0.08, opportunistic: 0.52 };
  let p = base[persona];
  if (partnerBetrayedMe) {
    if (persona === 'revenge') p = 0.95;
    else if (persona === 'aggressive' || persona === 'manipulative') p = Math.min(0.92, p + 0.2);
    else if (persona === 'loyal' || persona === 'diplomatic') p = Math.min(0.4, p + 0.2);
    else p = Math.min(0.85, p + 0.25);
  }
  if (partnerPublicBetrays > 0 && persona !== 'loyal' && persona !== 'diplomatic') p = Math.min(0.9, p + 0.12);
  if (partnerPublicBetrays > 0 && (persona === 'loyal' || persona === 'diplomatic')) p = Math.min(0.35, p + 0.08);
  return p;
}

function auctionFraction(persona: BotPersona, rng: Rng): number {
  const base: Record<BotPersona, number> = {
    cautious: 0.05, loyal: 0.10, diplomatic: 0.12, strategic: 0.28, opportunistic: 0.22,
    manipulative: 0.24, greedy: 0.32, aggressive: 0.38, revenge: 0.16, random: 0.18,
  };
  const jitter = persona === 'random' ? rng.next() * 0.3 : (rng.next() - 0.5) * 0.12;
  return Math.max(0, Math.min(0.9, base[persona] + jitter));
}

const POWER_WEIGHTS: Record<BotPersona, [AuctionPower, number][]> = {
  loyal: [['immunity', 55], ['spy', 20], ['double', 25]],
  aggressive: [['immunity', 45], ['double', 45], ['spy', 10]],
  manipulative: [['spy', 45], ['double', 35], ['immunity', 20]],
  greedy: [['immunity', 55], ['double', 35], ['spy', 10]],
  cautious: [['immunity', 75], ['spy', 15], ['double', 10]],
  revenge: [['double', 45], ['immunity', 40], ['spy', 15]],
  random: [['immunity', 34], ['spy', 33], ['double', 33]],
  strategic: [['immunity', 50], ['spy', 25], ['double', 25]],
  diplomatic: [['immunity', 45], ['spy', 40], ['double', 15]],
  opportunistic: [['double', 40], ['immunity', 35], ['spy', 25]],
};

const VOLUNTEER_CHANCE: Record<BotPersona, number> = {
  loyal: 0.14, diplomatic: 0.11, cautious: 0.07, random: 0.12, strategic: 0.05, revenge: 0.04,
  manipulative: 0.02, greedy: 0.01, aggressive: 0.01, opportunistic: 0.02,
};

function threatScore(view: PublicState, selfId: string, targetId: string, persona: BotPersona, mem: Memory, rng: Rng): number {
  const t = view.players.find((p) => p.id === targetId);
  if (!t) return -999;
  let score = t.secured / 25000 + rng.next() * 1.2;
  score += (mem.publicBetrayals.get(targetId) || 0) * 1.6;
  score += (mem.votedMe.get(targetId) || 0) * 1.1;
  if (mem.betrayers.has(targetId)) {
    score += persona === 'revenge' ? 7 : persona === 'loyal' || persona === 'diplomatic' ? 2.5 : 3.5;
  }
  switch (persona) {
    case 'aggressive':
    case 'greedy':
    case 'opportunistic':
      score += t.secured / 15000;
      break;
    case 'loyal':
    case 'diplomatic':
    case 'cautious':
      if (mem.cooperatedWithMe.has(targetId)) score -= 2.2;
      break;
    case 'strategic':
      score += (view.players.filter((p) => !p.eliminated).length <= 4 ? t.secured / 30000 : 0);
      break;
    case 'manipulative':
      score += (mem.votedMe.get(targetId) || 0) * 0.6;
      break;
    default:
      break;
  }
  if (targetId === selfId) score = -9999;
  return score;
}

function rankTargets(view: PublicState, selfId: string, ids: string[], persona: BotPersona, mem: Memory, rng: Rng): string[] {
  if (persona === 'random') return rng.shuffle(ids);
  return ids
    .map((id) => ({ id, s: threatScore(view, selfId, id, persona, mem, rng) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.id);
}

function bidOn(power: AuctionPower, secured: number, persona: BotPersona, rng: Rng, bump: number): ActionValue {
  if (secured <= 0) return { power, amount: 0 };
  const frac = Math.min(0.95, auctionFraction(persona, rng) + bump);
  const raw = Math.floor((secured * frac) / 250) * 250;
  return { power, amount: Math.max(0, Math.min(secured, raw)) };
}

export function chooseBotAction(view: PublicState, selfId: string, persona: BotPersona, rng: Rng): ActionValue | null {
  if (!view.you || !view.you.active || !view.you.inputKind) return null;
  const ik = view.you.inputKind;
  const mem = buildMemory(view, selfId);
  const partnerId = view.you.partnerId;
  const partnerBetrayedMe = !!partnerId && mem.betrayers.has(partnerId);
  const partnerBetrays = partnerId ? (mem.publicBetrayals.get(partnerId) || 0) : 0;
  const mistake = rng.chance(0.04);

  switch (ik) {
    case 'greed': {
      if (mistake) return rng.pick([0, 10000, 25000, 50000, 100000]);
      return pickWeighted(GREED_WEIGHTS[persona], rng);
    }
    case 'betrayal': {
      const p = stealChance(persona, partnerBetrayedMe, partnerBetrays, false) + (mistake ? 0.4 : 0);
      return rng.chance(Math.min(0.95, p)) ? 'steal' : 'share';
    }
    case 'sacrifice': {
      const me = view.players.find((p) => p.id === selfId);
      let p = VOLUNTEER_CHANCE[persona];
      if ((me?.secured ?? 0) === 0) p += 0.08; // nothing banked: leaving costs less
      if (mistake) p += 0.05;
      return rng.chance(Math.min(0.9, p)) ? 'volunteer' : 'stay';
    }
    case 'auction': {
      const me = view.players.find((p) => p.id === selfId);
      const secured = me?.secured ?? 0;
      const power = pickWeighted(POWER_WEIGHTS[persona], rng);
      return bidOn(power, secured, persona, rng, 0);
    }
    case 'rebid': {
      const me = view.players.find((p) => p.id === selfId);
      const secured = me?.secured ?? 0;
      const power: AuctionPower = view.you.rebidPower ?? 'immunity';
      return bidOn(power, secured, persona, rng, 0.08);
    }
    case 'vote2': {
      const others = view.players.filter((p) => !p.eliminated && p.id !== selfId).map((p) => p.id);
      const ranked = rankTargets(view, selfId, others, persona, mem, rng);
      return [ranked[0], ranked[1]].filter(Boolean) as string[];
    }
    case 'vote1': {
      const eligible = view.round.eligible.filter((id) => id !== selfId);
      if (eligible.length === 0) return null;
      if (view.round.kind === 'traitor' && view.you.role === 'traitor') {
        // The Traitor pushes votes toward the richest innocent player.
        const richest = eligible
          .map((id) => view.players.find((p) => p.id === id))
          .filter((p): p is NonNullable<typeof p> => !!p)
          .sort((a, b) => b.secured - a.secured)[0];
        if (richest) return richest.id;
      }
      const ranked = rankTargets(view, selfId, eligible, persona, mem, rng);
      return ranked[0];
    }
    case 'runoff': {
      const cands = view.round.tied.filter((id) => id !== selfId);
      if (cands.length === 0) return null;
      const ranked = rankTargets(view, selfId, cands, persona, mem, rng);
      return ranked[0];
    }
    case 'final': {
      const p = stealChance(persona, partnerBetrayedMe, partnerBetrays, true) + (mistake ? 0.3 : 0);
      return rng.chance(Math.min(0.95, p)) ? 'steal' : 'split';
    }
    default:
      return null;
  }
}

// ---------- contextual bot chat ----------
const GREED_MSGS = [
  "Everyone take 25k and we're safe.",
  'If we all stay under 300k, we ALL get paid.',
  "I'm taking 25k. Don't be a hero.",
  'Someone always gets greedy. Not me.',
  "Let's keep the total under the limit. Please.",
  'I have a bad feeling about this round.',
];
const PAIR_MSGS = [
  "I'll share if you do.",
  "Let's split. Easy money.",
  'Deal? I keep my word.',
  "Trust me. I'm sharing.",
  'We both walk away richer if we cooperate.',
];
const PAIR_ANGRY_MSGS = [
  'You said you would share last round.',
  'Why would I trust you after that?',
  'That was personal.',
];
const VOTE_MSGS = [
  'Vote him out before he gets to the final.',
  'Vote for the richest player.',
  "I'm voting for whoever stole last round.",
  "Don't vote for me. I've been loyal.",
  'We need to work together — take out the biggest threat.',
  "He's lying. Watch his balance, not his words.",
  'I knew it. The quiet ones are always dangerous.',
];
const TRAITOR_MSGS = [
  'One of us is playing us. Think before you vote.',
  "The Traitor is probably the quietest player here.",
  'If we all vote for the same suspect, the Traitor gets nothing.',
  "Don't split the vote. Pick one name.",
  "I'm innocent. Look at my choices last round.",
  'Someone here is stirring doubt on purpose.',
];
const SACRIFICE_MSGS = [
  'Does anyone volunteer? The prize pool needs that $250,000.',
  "If I leave, promise to vote out the biggest threat.",
  "Nobody leave — we can't lose a seat for nothing.",
  'If nobody volunteers, $100,000 burns. Think about that.',
  "Someone with nothing banked should step up.",
  "I'll stay. I don't trust the rest of you with my plan.",
];
const AUCTION_MSGS = [
  'Three powers tonight: Immunity, Spy or Double Vote.',
  "Immunity isn't worth your whole balance.",
  "I'm bidding small. Don't go crazy.",
  'Every dollar you bid goes back to the pool. Think.',
  'Spy tells you a secret. Double Vote settles a tie.',
];
const FINAL_MSGS = [
  "Let's split. Half of that is life-changing.",
  'After everything, let us be honest now.',
  "Trust me. I'm splitting.",
  "I know what you did. I still want to split.",
  'One final decision. Make it count.',
];

export function pickBotMessage(view: PublicState, selfId: string, persona: BotPersona, rng: Rng, lastMessage?: string | null): string | null {
  const mem = buildMemory(view, selfId);
  const partnerId = view.you?.partnerId ?? null;
  const partnerAngry = !!partnerId && mem.betrayers.has(partnerId);
  let pool: string[] = [];
  const kind = view.round.kind;
  if (kind === 'greed' && (view.step === 'action' || view.step === 'discussion')) pool = GREED_MSGS;
  else if (kind === 'betrayal' && view.step === 'action') pool = partnerAngry ? [...PAIR_ANGRY_MSGS, ...PAIR_MSGS] : PAIR_MSGS;
  else if (kind === 'democracy' && view.step === 'discussion') pool = VOTE_MSGS;
  else if (kind === 'traitor' && view.step === 'discussion') pool = TRAITOR_MSGS;
  else if (kind === 'sacrifice' && (view.step === 'discussion' || view.step === 'action')) pool = SACRIFICE_MSGS;
  else if (kind === 'auction' && view.step === 'action') pool = AUCTION_MSGS;
  else if (kind === 'finalBetrayal' && (view.step === 'discussion' || view.step === 'decision')) pool = FINAL_MSGS;
  else if (kind === 'finalJudgment' && view.step === 'voting') pool = VOTE_MSGS;
  if (pool.length === 0) return null;

  let msg = rng.pick(pool);
  if (pool.length > 1 && msg === lastMessage) msg = rng.pick(pool.filter((m) => m !== lastMessage));
  const ns = view.players.filter((p) => !p.eliminated && p.id !== selfId);
  const rich = [...ns].sort((a, b) => b.secured - a.secured)[0];
  if (!rich) return msg;

  if (kind === 'finalBetrayal') {
    const me = view.players.find((p) => p.id === selfId);
    const partner = view.players.find((p) => p.id === partnerId);
    const half = Math.floor(view.pool / 2);
    if (persona === 'revenge' && partnerAngry) {
      msg = rng.pick(['That was personal.', 'You said you would share last round.', 'This is for last round.']);
    } else if (msg.includes('Trust') && partner && me) {
      msg = `Trust me, ${partner.name}. We split $${half.toLocaleString('en-US')} each.`;
    } else if (msg.includes('I know') && partner) {
      msg = `I know what you did, ${partner.name}. I still want to split.`;
    }
  } else if ((kind === 'democracy' || kind === 'traitor') && msg.includes('richest')) {
    msg = `Vote for the richest player — ${rich.name} already has $${rich.secured.toLocaleString('en-US')}.`;
  } else if (persona === 'manipulative' && msg.includes("He's lying")) {
    msg = `${rich.name} is lying. Watch his balance, not his words.`;
  }
  return msg;
}

export function chooseBotChatDelay(rng: Rng, phaseRemainingMs: number): number {
  const max = Math.max(400, Math.min(phaseRemainingMs * 0.8, 9000));
  return 900 + Math.floor(rng.next() * Math.max(200, max - 900));
}
