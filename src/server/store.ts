// Shared data-store contract. Two adapters implement it:
// - db.ts: SQLite through better-sqlite3 (local development, tests, single host)
// - pgStore.ts: PostgreSQL through pg (Supabase in the cloud setup)
import crypto from 'node:crypto';
import type { GuestProfile, GuestStats, LeaderboardResponse, LeaderboardRow } from '../shared/protocol';
import type { MatchResults } from '../engine/types';
import type { LedgerEntry } from '../engine/ledger';

export interface GuestRow {
  id: string;
  token: string;
  username: string | null;
  pass_hash: string | null;
  name: string;
  xp: number;
  created_at: number;
  last_seen: number;
}

export interface RecordMatchParams {
  roomCode: string | null;
  results: MatchResults;
  ledger: LedgerEntry[];
  guestIdFor: (playerId: string) => string | null;
  rivalBetrayed: (playerId: string) => boolean;
}

export type RecordMatchResult = Record<string, { xpGained: number; newAchievements: string[] }>;

export interface StoreCounts {
  matchesPlayedTotal: number;
  matchesPlayedToday: number;
  competitiveMatchesTotal: number;
  guestsTotal: number;
}

export interface LeaderboardAggregate {
  guestId: string;
  name: string;
  matches: number;
  total: number;
  best: number;
  betrayals: number;
  coop: number;
  finals: number;
  wins: number;
}

type MaybePromise<T> = T | Promise<T>;

export interface DataStore {
  createGuest(name?: string): MaybePromise<GuestRow>;
  guestByToken(token: string): MaybePromise<GuestRow | null>;
  guestById(id: string): MaybePromise<GuestRow | null>;
  setGuestName(id: string, name: string): MaybePromise<void>;
  touchGuest(id: string): MaybePromise<void>;
  registerAccount(guestId: string, username: string, password: string): MaybePromise<{ ok: true } | { ok: false; error: string }>;
  loginAccount(username: string, password: string): MaybePromise<GuestRow | null>;
  getStats(guestId: string): MaybePromise<GuestStats>;
  getProfile(guestId: string): MaybePromise<GuestProfile | null>;
  recordMatch(params: RecordMatchParams): MaybePromise<RecordMatchResult>;
  leaderboard(period: 'daily' | 'weekly' | 'all', category: string): MaybePromise<LeaderboardResponse>;
  saveReport(reporterId: string | null, targetName: string, reason: string, matchId: string | null): MaybePromise<void>;
  recordAnalytics(name: string, guestId: string | null, meta: Record<string, unknown> | null, matchId?: string | null): MaybePromise<void>;
  counts(): MaybePromise<StoreCounts>;
  /** Optional startup check. Remote stores connect and create tables here. */
  init?(): Promise<void>;
  /** Optional keep-alive query. Remote stores ping the database with it. */
  ping?(): Promise<void>;
  close(): MaybePromise<void>;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

// Same ranking rules for both stores: the SQL only returns aggregates.
export function shapeLeaderboard(
  period: 'daily' | 'weekly' | 'all',
  category: string,
  raw: LeaderboardAggregate[],
): LeaderboardResponse {
  let rows: LeaderboardRow[] = [];
  const cat = category || 'earnings';
  if (cat === 'finalist_rate') {
    rows = raw
      .filter((r) => r.matches >= 3)
      .map((r) => ({
        rank: 0, name: r.name || 'Anonymous', value: Math.round((r.finals / r.matches) * 1000) / 10,
        matches: r.matches, extra: `${r.finals}/${r.matches} finals`,
      }))
      .sort((a, b) => b.value - a.value || b.matches - a.matches)
      .slice(0, 20)
      .map((r, i) => ({ ...r, rank: i + 1 }));
  } else {
    const valueOf = (r: LeaderboardAggregate) => {
      switch (cat) {
        case 'single': return r.best;
        case 'betrayals': return r.betrayals;
        case 'cooperative': return r.coop;
        default: return r.total;
      }
    };
    rows = raw
      .map((r) => ({
        rank: 0, name: r.name || 'Anonymous', value: valueOf(r), matches: r.matches,
        extra: cat === 'earnings' ? `best $${r.best.toLocaleString('en-US')}` : `${r.matches} ranked matches`,
      }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value || b.matches - a.matches || a.name.localeCompare(b.name))
      .slice(0, 20)
      .map((r, i) => ({ ...r, rank: i + 1 }));
  }
  return {
    period, category: cat, rows,
    note: 'Competitive boards count only ranked public Quick Play matches with at least 5 human players. Practice and bot-heavy matches are excluded.',
  };
}

