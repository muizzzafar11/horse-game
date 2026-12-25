// Shared domain types for TRUST NOBODY.

export type MatchMode = 'quick' | 'private' | 'practice';

export type BotPersona =
  | 'loyal' | 'aggressive' | 'manipulative' | 'greedy' | 'cautious'
  | 'revenge' | 'random' | 'strategic' | 'diplomatic' | 'opportunistic';

export const BOT_PERSONAS: BotPersona[] = [
  'loyal', 'aggressive', 'manipulative', 'greedy', 'cautious',
  'revenge', 'random', 'strategic', 'diplomatic', 'opportunistic',
];

export const BOT_PERSONA_LABEL: Record<BotPersona, string> = {
  loyal: 'Loyal', aggressive: 'Aggressive', manipulative: 'Manipulative', greedy: 'Greedy',
  cautious: 'Cautious', revenge: 'Revenge-driven', random: 'Random', strategic: 'Strategic',
  diplomatic: 'Diplomatic', opportunistic: 'Opportunistic',
};

export type RoundKind =
  | 'greed' | 'betrayal' | 'democracy' | 'traitor'
  | 'sacrifice' | 'auction' | 'finalJudgment' | 'finalBetrayal';

export type Step =
  | 'intro' | 'action' | 'discussion' | 'voting' | 'runoff'
  | 'rebid' | 'decision' | 'reveal' | 'results';

export type InputKind =
  | 'greed' | 'betrayal' | 'auction' | 'sacrifice'
  | 'vote2' | 'vote1' | 'runoff' | 'rebid' | 'final';

export type AuctionPower = 'immunity' | 'spy' | 'double';

export const AUCTION_POWERS: AuctionPower[] = ['immunity', 'spy', 'double'];

export const AUCTION_POWER_LABEL: Record<AuctionPower, string> = {
  immunity: 'Immunity', spy: 'Spy', double: 'Double Vote',
};

export const AUCTION_POWER_DESC: Record<AuctionPower, string> = {
  immunity: 'You go straight to the final two. No vote can touch you.',
  spy: 'Privately see one other player\'s secret objective.',
  double: 'Your next elimination vote counts twice.',
};

export interface AuctionBid { id: string; power: AuctionPower; amount: number; }

export type ActionValue = number | string | string[] | { power: AuctionPower; amount: number };

export interface Durations {
  intro: number;
  greed: number;
  betrayal: number;
  sacrifice: number;
  auction: number;
  auctionRebid: number;
  discussion: number;
  voting: number;
  runoff: number;
  finalNegotiate: number;
  finalDecision: number;
  reveal: number;
  finalReveal: number;
}

export const DURATIONS_NORMAL: Durations = {
  intro: 4000,
  greed: 25000,
  betrayal: 20000,
  sacrifice: 20000,
  auction: 25000,
  auctionRebid: 10000,
  discussion: 35000,
  voting: 15000,
  runoff: 10000,
  finalNegotiate: 45000,
  finalDecision: 20000,
  reveal: 9000,
  finalReveal: 13000,
};

export const DURATIONS_FAST: Durations = {
  intro: 300,
  greed: 1200,
  betrayal: 1000,
  sacrifice: 1000,
  auction: 1000,
  auctionRebid: 600,
  discussion: 1200,
  voting: 1000,
  runoff: 600,
  finalNegotiate: 1200,
  finalDecision: 1000,
  reveal: 500,
  finalReveal: 900,
};

export interface PlayerSeed {
  id: string;
  name: string;
  character: number;
  isBot: boolean;
  botPersona?: BotPersona | null;
}

// ---------- secret objectives ----------
export type ObjectiveKey = 'loyalist' | 'manipulator' | 'billionaire' | 'protector' | 'double_agent';

export interface ObjectiveDef {
  key: ObjectiveKey;
  title: string;
  description: string;
  reward: number;
}

export const OBJECTIVES: ObjectiveDef[] = [
  { key: 'loyalist', title: 'The Loyalist', description: 'Never choose STEAL in any round.', reward: 50_000 },
  { key: 'manipulator', title: 'The Manipulator', description: 'Make three other players vote for the same target as you in one Democracy vote.', reward: 60_000 },
  { key: 'billionaire', title: 'The Billionaire', description: 'Hold $150,000 or more in secured money before the finale.', reward: 80_000 },
  { key: 'protector', title: 'The Protector', description: 'Your secret shield saves your assigned player once from a Democracy elimination. You also win if they reach the final two.', reward: 60_000 },
  { key: 'double_agent', title: 'The Double Agent', description: 'Share with a partner in Betrayal, then help eliminate that same partner with your vote.', reward: 70_000 },
];

export const OBJECTIVE_BY_KEY: Record<ObjectiveKey, ObjectiveDef> = OBJECTIVES.reduce((acc, o) => {
  acc[o.key] = o;
  return acc;
}, {} as Record<ObjectiveKey, ObjectiveDef>);

export const OBJECTIVE_MANIPULATOR_NEEDED = 3;
// Tuned from the pitch's $300,000: before the finale the maximum possible secured balance
// is $300,000 (Greed $100k + Betrayal $50k + Traitor $150k), so $150,000 keeps it hard but reachable.
export const OBJECTIVE_BILLIONAIRE_TARGET = 150_000;

export interface PlayerState {
  id: string;
  name: string;
  character: number;
  isBot: boolean;
  persona: BotPersona | null;
  secured: number;
  eliminated: boolean;
  eliminatedRound: number | null;
  immunity: boolean;
  finalist: boolean;
  finalDecision: 'split' | 'steal' | null;
  connected: boolean;
  // behavioural stats (revealed at results)
  betrayals: number;
  betrayalsSucceeded: number;
  betrayedBy: string[];
  votesReceived: number;
  cooperative: number;
  // secret objectives and tokens
  objective: ObjectiveKey;
  objectiveDone: boolean;
  bonus: number;
  ward: string | null;
  shieldUsed: boolean;
  powerDouble: boolean;
  spyTarget: string | null;
}

export interface PublicPlayer {
  id: string;
  name: string;
  character: number;
  isBot: boolean;
  persona: BotPersona | null;
  secured: number;
  eliminated: boolean;
  eliminatedRound: number | null;
  immunity: boolean;
  doubleVote: boolean;
  finalist: boolean;
  connected: boolean;
  locked: boolean;
  finalDecision: 'split' | 'steal' | null;
}

export interface PairInfo { a: string; b: string; }
export interface Vote2Ballot { voter: string; targets: string[]; }
export interface Vote1Ballot { voter: string; target: string | null; }

export interface RunoffInfo {
  context: 'democracy' | 'finalJudgment';
  candidates: string[];
  ballots: Vote1Ballot[];
  counts: Record<string, number>;
  random: boolean;
  locked: string[];
  selected: string[];
}

export interface GreedReveal {
  kind: 'greed';
  picks: { id: string; amount: number }[];
  total: number;
  limit: number;
  success: boolean;
}

export interface PairReveal {
  a: string;
  b: string;
  aChoice: string;
  bChoice: string;
  aGain: number;
  bGain: number;
}

export interface BetrayalReveal {
  kind: 'betrayal';
  pairs: PairReveal[];
}

export interface ProtectorSave {
  protectorId: string;
  wardId: string;
  replacementId: string | null;
}

export interface DemocracyReveal {
  kind: 'democracy';
  ballots: Vote2Ballot[];
  counts: Record<string, number>;
  eliminated: string[];
  runoff: RunoffInfo | null;
  saves: ProtectorSave[];
}

export interface TraitorReveal {
  kind: 'traitor';
  traitorId: string;
  ballots: Vote1Ballot[];
  counts: Record<string, number>;
  accusedId: string | null;
  accusedVotes: number;
  threshold: number;
  success: boolean;
  bonus: number;
}

export interface SacrificeReveal {
  kind: 'sacrifice';
  volunteers: string[];
  chosen: string | null;
  success: boolean;
  grant: number;
  burned: number;
  random: boolean;
}

export interface AuctionPowerResult {
  power: AuctionPower;
  winner: string | null;
  winningBid: number;
}

export interface AuctionRebidInfo {
  power: AuctionPower;
  candidates: string[];
  bids: { id: string; amount: number }[];
  random: boolean;
}

export interface AuctionReveal {
  kind: 'auction';
  bids: AuctionBid[];
  powers: AuctionPowerResult[];
  rebid: AuctionRebidInfo[] | null;
}

export interface FinalJudgmentReveal {
  kind: 'finalJudgment';
  immuneId: string | null;
  ballots: Vote1Ballot[];
  counts: Record<string, number>;
  runoff: RunoffInfo | null;
  finalists: string[];
  eliminated: string[];
  random: boolean;
}

export interface FinalBetrayalReveal {
  kind: 'finalBetrayal';
  a: string;
  b: string;
  aChoice: 'split' | 'steal';
  bChoice: 'split' | 'steal';
  poolBefore: number;
  payouts: Record<string, number>;
  burned: number;
  winner: string | null;
  remainderTo: string | null;
}

export type RevealData =
  | GreedReveal | BetrayalReveal | DemocracyReveal | TraitorReveal | SacrificeReveal
  | AuctionReveal | FinalJudgmentReveal | FinalBetrayalReveal;

export interface RevealRecord {
  roundNumber: number;
  kind: RoundKind;
  title: string;
  reveal: RevealData;
}

export interface TimelineEntry {
  round: string;
  title: string;
  text: string;
}

export interface PersonalityResult {
  key: string;
  title: string;
  sentence: string;
}

export interface PlayerObjectiveResult {
  key: ObjectiveKey;
  title: string;
  description: string;
  reward: number;
  achieved: boolean;
  wardId: string | null;
  wardName: string | null;
}

export interface PlayerResult {
  id: string;
  name: string;
  character: number;
  isBot: boolean;
  persona: BotPersona | null;
  rank: number;
  secured: number;
  bonus: number;
  objective: PlayerObjectiveResult;
  roundsSurvived: number;
  betrayals: number;
  betrayalsSucceeded: number;
  betrayedBy: number;
  votesReceived: number;
  cooperative: number;
  finalist: boolean;
  finalDecision: 'split' | 'steal' | null;
  eliminatedRound: number | null;
  personality: PersonalityResult;
}

export interface MatchResults {
  matchId: string;
  mode: MatchMode;
  practice: boolean;
  ranked: boolean;
  durationMs: number;
  startedAt: number;
  endedAt: number;
  startingPool: number;
  minted: number;
  burned: number;
  winnerId: string;
  finalists: string[];
  finalOutcome: { a: string; b: string; aChoice: string; bChoice: string; poolBefore: number; burned: number } | null;
  humanCount: number;
  botCount: number;
  players: PlayerResult[];
  timeline: TimelineEntry[];
}

export interface RoundPublic {
  kind: RoundKind;
  step: Step;
  roundNumber: number;
  title: string;
  totalRounds: number;
  pairs: PairInfo[];
  eligible: string[];
  tied: string[];
  rebidTies: { power: AuctionPower; tied: string[] }[];
  limit: number | null;
  immunityId: string | null;
  poolBeforeAuction: number | null;
  activeCount: number;
}

export interface PrivateObjective {
  key: ObjectiveKey;
  title: string;
  description: string;
  reward: number;
  wardId: string | null;
}

export interface PrivateView {
  id: string;
  active: boolean;
  submitted: boolean;
  choice: ActionValue | null;
  partnerId: string | null;
  inputKind: InputKind | null;
  objective: PrivateObjective | null;
  role: 'traitor' | null;
  spy: { playerId: string; objective: ObjectiveKey } | null;
  rebidPower: AuctionPower | null;
}

export interface PublicState {
  matchId: string;
  mode: MatchMode;
  practice: boolean;
  ranked: boolean;
  version: number;
  serverNow: number;
  deadline: number;
  phaseStartedAt: number;
  step: Step;
  inputKind: InputKind | null;
  players: PublicPlayer[];
  pool: number;
  burned: number;
  minted: number;
  startingPool: number;
  round: RoundPublic;
  you: PrivateView | null;
  isSpectator: boolean;
  reveal: RevealData | null;
  results: MatchResults | null;
  history: RevealRecord[];
  timeline: TimelineEntry[];
}

export interface MatchConfig {
  id: string;
  mode: MatchMode;
  practice: boolean;
  ranked: boolean;
  seed: number;
  players: PlayerSeed[];
  durations: Durations;
  now: number;
}

export const GREED_OPTIONS = [0, 10000, 25000, 50000, 100000] as const;
export const GREED_LIMIT = 300_000;
export const STARTING_POOL = 1_000_000;
export const TARGET_PLAYERS = 10;

export const TRAITOR_BONUS = 150_000;
export const TRAITOR_VOTES_NEEDED = 3;
export const SACRIFICE_GRANT = 250_000;
export const SACRIFICE_BURN = 100_000;

export const ROUND_SEQUENCE: { kind: RoundKind; title: string; short: string }[] = [
  { kind: 'greed', title: 'GREED', short: 'Greed' },
  { kind: 'betrayal', title: 'BETRAYAL', short: 'Betrayal' },
  { kind: 'democracy', title: 'DEMOCRACY', short: 'Democracy' },
  { kind: 'traitor', title: 'THE TRAITOR', short: 'Traitor' },
  { kind: 'democracy', title: 'DEMOCRACY', short: 'Democracy' },
  { kind: 'sacrifice', title: 'THE SACRIFICE', short: 'Sacrifice' },
  { kind: 'democracy', title: 'DEMOCRACY', short: 'Democracy' },
  { kind: 'auction', title: 'THE AUCTION', short: 'Auction' },
  { kind: 'finalJudgment', title: 'FINAL JUDGMENT', short: 'Judgment' },
  { kind: 'finalBetrayal', title: 'THE ULTIMATE BETRAYAL', short: 'Ultimate Betrayal' },
];

export const QUICK_MESSAGES = [
  'Trust me.',
  "Let's split.",
  "Don't vote for me.",
  "He's lying.",
  "She's lying.",
  'Deal.',
  'I knew it.',
  'That was personal.',
  'We need to work together.',
  'Vote for the richest player.',
];

export const PERSONALITY_TITLES: Record<string, string> = {
  millionaire: 'The Millionaire',
  master_manipulator: 'Master Manipulator',
  innocent: 'The Innocent',
  silent_strategist: 'Silent Strategist',
  ruthless: 'Ruthless Betrayer',
  survivor: 'The Survivor',
  diplomat: 'The Diplomat',
  opportunist: 'The Opportunist',
  loyalist: 'The Loyalist',
  mastermind: 'The Mastermind',
  public_enemy: 'Public Enemy',
  unlucky: 'The Unlucky One',
};

export const ACHIEVEMENTS: { key: string; name: string; description: string }[] = [
  { key: 'first_betrayal', name: 'First Betrayal', description: 'Steal or break a deal for the first time.' },
  { key: 'never_tell_a_lie', name: 'Never Tell a Lie', description: 'Finish a match without betraying anyone.' },
  { key: 'million_dollar_decision', name: 'Million Dollar Decision', description: 'Reach the final or secure at least $500,000.' },
  { key: 'survive_three_votes', name: 'Survive Three Votes', description: 'Survive all three Democracy votes.' },
  { key: 'everyone_hates_me', name: 'Everyone Hates Me', description: 'Receive five or more votes in one match.' },
  { key: 'perfect_cooperation', name: 'Perfect Cooperation', description: 'Three cooperative payouts with zero betrayals.' },
  { key: 'trust_issues', name: 'Trust Issues', description: 'Get betrayed by two different players in one match.' },
  { key: 'double_crossed', name: 'Double Crossed', description: 'Reach the final against someone who betrayed you earlier.' },
  { key: 'final_survivor', name: 'Final Survivor', description: 'Win a match.' },
  { key: 'master_negotiator', name: 'Master Negotiator', description: 'Split the final prize and finish as the top earner.' },
];
