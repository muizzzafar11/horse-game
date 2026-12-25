import type { PersonalityResult, PlayerResult } from './types';

export interface PersonalityInput {
  rank: number;
  secured: number;
  roundsSurvived: number;
  betrayals: number;
  betrayalsSucceeded: number;
  betrayedBy: number;
  votesReceived: number;
  cooperative: number;
  finalist: boolean;
  finalDecision: 'split' | 'steal' | null;
  eliminatedRound: number | null;
}

export function formatMoney(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

export interface PersonalityContext {
  isWinner: boolean;
  totalPlayers: number;
}

// Deterministic, entertainment-focused classification based only on real match stats.
export function classifyPlayer(p: PersonalityInput, ctx: PersonalityContext): PersonalityResult {
  const money = formatMoney(p.secured);
  const title = (key: string, sentence: string): PersonalityResult => {
    const titles: Record<string, string> = {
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
    return { key, title: titles[key] || 'The Survivor', sentence };
  };

  if ((ctx.isWinner || p.rank === 1) && p.secured >= 500_000) {
    return title('millionaire', `You outlasted ${ctx.totalPlayers - 1} players and walked away with the biggest share: ${money}.`);
  }
  if (ctx.isWinner && p.finalDecision === 'steal') {
    return title('ruthless', `You looked your last rival in the eye, chose STEAL, and took home ${money} as the top earner.`);
  }
  if (p.votesReceived >= 4) {
    return title('public_enemy', `The table voted for you ${p.votesReceived} times, yet you still walked away with ${money}.`);
  }
  if (p.betrayalsSucceeded >= 2 && p.betrayals >= 3) {
    return title('master_manipulator', `You broke ${p.betrayals} promises, made ${p.betrayalsSucceeded} of them pay, and banked ${money}.`);
  }
  if (p.betrayals === 0 && p.cooperative >= 2 && p.votesReceived <= 1) {
    return title('innocent', `You never broke a promise and collected ${money} while playing fair.`);
  }
  if (p.betrayals === 0 && p.betrayedBy >= 1) {
    return title('loyalist', `You kept every promise. ${p.betrayedBy === 1 ? 'One player' : p.betrayedBy + ' players'} still stabbed you in the back. You kept ${money}.`);
  }
  if (p.betrayals === 0 && p.cooperative >= 1) {
    return title('diplomat', `You built trust instead of breaking it and secured ${money}.`);
  }
  if (p.finalist && p.betrayalsSucceeded >= 1 && p.betrayals <= 2) {
    return title('mastermind', `You saved your one big move for when it mattered, reached the final, and secured ${money}.`);
  }
  if (p.finalist && p.betrayals <= 1) {
    return title('silent_strategist', `Few words, fewer mistakes. You quietly negotiated your way to the final and ${money}.`);
  }
  if (p.betrayalsSucceeded >= 1) {
    return title('opportunist', `When trust was on the table, you took the bigger slice. Total secured: ${money}.`);
  }
  if (p.betrayedBy >= 2) {
    return title('unlucky', `Betrayed by ${p.betrayedBy} different players, you still walked away with ${money}.`);
  }
  if (p.betrayals >= 1) {
    return title('opportunist', `You tried to take more than your share ${p.betrayals === 1 ? 'once' : p.betrayals + ' times'} and left with ${money}.`);
  }
  return title('survivor', `You survived ${p.roundsSurvived} rounds, kept your head down, and secured ${money}.`);
}

export interface AchievementContext {
  isWinner: boolean;
  finalRivalBetrayedMe: boolean;
}

// Returns the achievement keys earned by this player in this match.
export function evaluateAchievements(p: PlayerResult, ctx: AchievementContext): string[] {
  const out: string[] = [];
  if (p.betrayals >= 1) out.push('first_betrayal');
  if (p.betrayals === 0) out.push('never_tell_a_lie');
  if (p.finalist || p.secured >= 500_000) out.push('million_dollar_decision');
  if (p.roundsSurvived >= 8 && p.votesReceived >= 1) out.push('survive_three_votes');
  if (p.votesReceived >= 5) out.push('everyone_hates_me');
  if (p.cooperative >= 3 && p.betrayals === 0) out.push('perfect_cooperation');
  if (p.betrayedBy >= 2) out.push('trust_issues');
  if (p.finalist && ctx.finalRivalBetrayedMe) out.push('double_crossed');
  if (ctx.isWinner) out.push('final_survivor');
  if (ctx.isWinner && p.finalist && p.finalDecision === 'split') out.push('master_negotiator');
  return out;
}

export function xpForMatch(result: PlayerResult, isWinner: boolean): number {
  return 60 + (result.finalist ? 80 : 0) + (isWinner ? 150 : 0) + Math.floor(result.secured / 10_000) + Math.min(10, result.roundsSurvived) * 5;
}

export function levelForXp(xp: number): number {
  return Math.max(1, Math.floor(Math.sqrt(Math.max(0, xp) / 120)) + 1);
}

// Cosmetic unlocks only. No gameplay advantage.
export const COSMETIC_UNLOCKS: { level: number; name: string; description: string }[] = [
  { level: 2, name: 'Gold Nameplate', description: 'A subtle gold border around your name in lobbies.' },
  { level: 3, name: 'Vault Emblem', description: 'A vault badge next to your profile.' },
  { level: 4, name: 'Crown Reaction', description: 'An extra reaction style on your nameplate.' },
  { level: 5, name: 'Diamond Nameplate', description: 'A sharp diamond-cut nameplate frame.' },
  { level: 7, name: 'Spotlight Entrance', description: 'Your platform glows brighter when you join a room.' },
];

export function unlocksForLevel(level: number) {
  return COSMETIC_UNLOCKS.filter((u) => level >= u.level);
}
