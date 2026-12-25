// SQLite store (better-sqlite3) for local development, tests and single-host use.
// In production with Supabase, set DATABASE_URL: pgStore.ts is used then.
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GuestProfile, GuestStats, LeaderboardResponse } from '../shared/protocol';
import type { BotPersona, PlayerResult } from '../engine/types';
import { evaluateAchievements, levelForXp, xpForMatch } from '../engine/profile';
import {
  hashPassword, verifyPassword, shapeLeaderboard,
  type DataStore, type GuestRow, type LeaderboardAggregate, type RecordMatchParams, type RecordMatchResult,
} from './store';

export type { GuestRow } from './store';

export class Store implements DataStore {
  readonly db: Database.Database;
  private stmts: Record<string, Database.Statement> = {};

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      const dir = path.dirname(databasePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new Database(databasePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
    this.prepare();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS guests (
        id TEXT PRIMARY KEY,
        token TEXT UNIQUE NOT NULL,
        username TEXT UNIQUE,
        pass_hash TEXT,
        name TEXT NOT NULL DEFAULT '',
        xp INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        room_code TEXT,
        mode TEXT NOT NULL,
        practice INTEGER NOT NULL DEFAULT 0,
        ranked INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        winner_id TEXT,
        winner_name TEXT,
        human_count INTEGER NOT NULL,
        bot_count INTEGER NOT NULL,
        pool_burned INTEGER NOT NULL DEFAULT 0,
        minted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_matches_ended ON matches(ended_at);
      CREATE TABLE IF NOT EXISTS match_players (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL,
        guest_id TEXT,
        name TEXT NOT NULL,
        character INTEGER NOT NULL,
        is_bot INTEGER NOT NULL DEFAULT 0,
        persona TEXT,
        rank INTEGER NOT NULL,
        secured INTEGER NOT NULL,
        eliminated_round INTEGER,
        rounds_survived INTEGER NOT NULL,
        betrayals INTEGER NOT NULL DEFAULT 0,
        betrayals_succeeded INTEGER NOT NULL DEFAULT 0,
        betrayed_by INTEGER NOT NULL DEFAULT 0,
        votes_received INTEGER NOT NULL DEFAULT 0,
        cooperative INTEGER NOT NULL DEFAULT 0,
        finalist INTEGER NOT NULL DEFAULT 0,
        final_decision TEXT,
        personality TEXT,
        is_winner INTEGER NOT NULL DEFAULT 0,
        bonus INTEGER NOT NULL DEFAULT 0,
        objective TEXT,
        objective_done INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_mp_guest ON match_players(guest_id);
      CREATE INDEX IF NOT EXISTS idx_mp_match ON match_players(match_id);
      CREATE TABLE IF NOT EXISTS ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL,
        round INTEGER,
        type TEXT NOT NULL,
        player_id TEXT,
        amount INTEGER NOT NULL,
        note TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_ledger_match ON ledger(match_id);
      CREATE TABLE IF NOT EXISTS achievements (
        guest_id TEXT NOT NULL,
        key TEXT NOT NULL,
        unlocked_at INTEGER NOT NULL,
        PRIMARY KEY (guest_id, key)
      );
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at INTEGER NOT NULL,
        reporter_id TEXT,
        target_name TEXT,
        reason TEXT,
        match_id TEXT
      );
      CREATE TABLE IF NOT EXISTS analytics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        guest_id TEXT,
        match_id TEXT,
        meta TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_analytics_name_time ON analytics(name, created_at);
    `);
    // Lightweight migrations for databases created by earlier versions.
    this.ensureColumn('matches', 'minted', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('match_players', 'bonus', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('match_players', 'objective', 'TEXT');
    this.ensureColumn('match_players', 'objective_done', 'INTEGER NOT NULL DEFAULT 0');
  }

  private ensureColumn(table: string, column: string, ddl: string) {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }

  private prepare() {
    const db = this.db;
    this.stmts = {
      guestByToken: db.prepare('SELECT * FROM guests WHERE token = ?'),
      guestById: db.prepare('SELECT * FROM guests WHERE id = ?'),
      guestByUsername: db.prepare('SELECT * FROM guests WHERE username = ?'),
      insertGuest: db.prepare('INSERT INTO guests (id, token, name, xp, created_at, last_seen) VALUES (?, ?, ?, 0, ?, ?)'),
      updateName: db.prepare('UPDATE guests SET name = ?, last_seen = ? WHERE id = ?'),
      touchGuest: db.prepare('UPDATE guests SET last_seen = ? WHERE id = ?'),
      setAccount: db.prepare('UPDATE guests SET username = ?, pass_hash = ? WHERE id = ?'),
      addXp: db.prepare('UPDATE guests SET xp = xp + ? WHERE id = ?'),
      insertMatch: db.prepare(`INSERT INTO matches
        (id, room_code, mode, practice, ranked, started_at, ended_at, duration_ms, winner_id, winner_name, human_count, bot_count, pool_burned, minted)
        VALUES (@id, @room_code, @mode, @practice, @ranked, @started_at, @ended_at, @duration_ms, @winner_id, @winner_name, @human_count, @bot_count, @pool_burned, @minted)`),
      insertMatchPlayer: db.prepare(`INSERT INTO match_players
        (match_id, guest_id, name, character, is_bot, persona, rank, secured, eliminated_round, rounds_survived, betrayals, betrayals_succeeded, betrayed_by, votes_received, cooperative, finalist, final_decision, personality, is_winner, bonus, objective, objective_done)
        VALUES (@match_id, @guest_id, @name, @character, @is_bot, @persona, @rank, @secured, @eliminated_round, @rounds_survived, @betrayals, @betrayals_succeeded, @betrayed_by, @votes_received, @cooperative, @finalist, @final_decision, @personality, @is_winner, @bonus, @objective, @objective_done)`),
      insertLedger: db.prepare('INSERT INTO ledger (match_id, round, type, player_id, amount, note) VALUES (?, ?, ?, ?, ?, ?)'),
      insertAchievement: db.prepare('INSERT OR IGNORE INTO achievements (guest_id, key, unlocked_at) VALUES (?, ?, ?)'),
      listAchievements: db.prepare('SELECT key FROM achievements WHERE guest_id = ? ORDER BY unlocked_at ASC'),
      hasAchievement: db.prepare('SELECT 1 FROM achievements WHERE guest_id = ? AND key = ?'),
      insertReport: db.prepare('INSERT INTO reports (created_at, reporter_id, target_name, reason, match_id) VALUES (?, ?, ?, ?, ?)'),
      insertAnalytics: db.prepare('INSERT INTO analytics (name, guest_id, match_id, meta, created_at) VALUES (?, ?, ?, ?, ?)'),
    };
  }

  close() {
    this.db.close();
  }

  // ---------- guests ----------
  createGuest(name = ''): GuestRow {
    const now = Date.now();
    const id = 'g_' + crypto.randomBytes(9).toString('hex');
    const token = crypto.randomBytes(24).toString('hex');
    this.stmts.insertGuest.run(id, token, name, now, now);
    return this.stmts.guestById.get(id) as GuestRow;
  }

  guestByToken(token: string): GuestRow | null {
    if (!token || typeof token !== 'string' || token.length > 128) return null;
    return (this.stmts.guestByToken.get(token) as GuestRow | undefined) ?? null;
  }

  guestById(id: string): GuestRow | null {
    return (this.stmts.guestById.get(id) as GuestRow | undefined) ?? null;
  }

  setGuestName(id: string, name: string): void {
    this.stmts.updateName.run(name, Date.now(), id);
  }

  touchGuest(id: string): void {
    this.stmts.touchGuest.run(Date.now(), id);
  }

  registerAccount(guestId: string, username: string, password: string): { ok: true } | { ok: false; error: string } {
    const existing = this.stmts.guestByUsername.get(username);
    if (existing) return { ok: false, error: 'username_taken' };
    const guest = this.guestById(guestId);
    if (!guest) return { ok: false, error: 'no_guest' };
    if (guest.username) return { ok: false, error: 'already_registered' };
    this.stmts.setAccount.run(username, hashPassword(password), guestId);
    return { ok: true };
  }

  loginAccount(username: string, password: string): GuestRow | null {
    const guest = this.stmts.guestByUsername.get(username) as GuestRow | undefined;
    if (!guest || !guest.pass_hash) return null;
    if (!verifyPassword(password, guest.pass_hash)) return null;
    return guest;
  }

  // ---------- profile ----------
  getStats(guestId: string): GuestStats {
    const row = this.db.prepare(`
      SELECT
        COALESCE(COUNT(DISTINCT p.match_id), 0) AS matches,
        COALESCE(SUM(CASE WHEN m.ranked = 1 THEN 1 ELSE 0 END), 0) AS rankedMatches,
        COALESCE(SUM(p.is_winner), 0) AS wins,
        COALESCE(SUM(p.finalist), 0) AS finals,
        COALESCE(SUM(p.secured), 0) AS totalSecured,
        COALESCE(MAX(p.secured), 0) AS bestSecured,
        COALESCE(SUM(p.betrayals), 0) AS betrayals,
        COALESCE(SUM(p.betrayals_succeeded), 0) AS betrayalsSucceeded,
        COALESCE(SUM(p.cooperative), 0) AS cooperative,
        COALESCE(SUM(p.votes_received), 0) AS votesReceived
      FROM match_players p JOIN matches m ON m.id = p.match_id
      WHERE p.guest_id = ?
    `).get(guestId) as GuestStats;
    return row;
  }

  getProfile(guestId: string): GuestProfile | null {
    const guest = this.guestById(guestId);
    if (!guest) return null;
    const achievements = (this.stmts.listAchievements.all(guestId) as { key: string }[]).map((r) => r.key);
    return {
      id: guest.id,
      name: guest.name,
      username: guest.username,
      xp: guest.xp,
      level: levelForXp(guest.xp),
      achievements,
      stats: this.getStats(guestId),
    };
  }

  // ---------- match persistence ----------
  recordMatch(params: RecordMatchParams): RecordMatchResult {
    const { results, ledger } = params;
    const now = Date.now();
    const winner = results.players.find((p) => p.id === results.winnerId);
    const out: RecordMatchResult = {};

    const tx = this.db.transaction(() => {
      this.stmts.insertMatch.run({
        id: results.matchId,
        room_code: params.roomCode,
        mode: results.mode,
        practice: results.practice ? 1 : 0,
        ranked: results.ranked ? 1 : 0,
        started_at: results.startedAt,
        ended_at: results.endedAt,
        duration_ms: results.durationMs,
        winner_id: results.winnerId,
        winner_name: winner?.name ?? null,
        human_count: results.humanCount,
        bot_count: results.botCount,
        pool_burned: results.burned,
        minted: results.minted,
      });
      for (const p of results.players) {
        const guestId = p.isBot ? null : params.guestIdFor(p.id);
        this.stmts.insertMatchPlayer.run({
          match_id: results.matchId,
          guest_id: guestId,
          name: p.name,
          character: p.character,
          is_bot: p.isBot ? 1 : 0,
          persona: p.persona,
          rank: p.rank,
          secured: p.secured,
          eliminated_round: p.eliminatedRound,
          rounds_survived: p.roundsSurvived,
          betrayals: p.betrayals,
          betrayals_succeeded: p.betrayalsSucceeded,
          betrayed_by: p.betrayedBy,
          votes_received: p.votesReceived,
          cooperative: p.cooperative,
          finalist: p.finalist ? 1 : 0,
          final_decision: p.finalDecision,
          personality: p.personality.key,
          is_winner: p.id === results.winnerId ? 1 : 0,
          bonus: p.bonus,
          objective: p.objective.key,
          objective_done: p.objective.achieved ? 1 : 0,
        });
      }
      for (const l of ledger) {
        this.stmts.insertLedger.run(results.matchId, l.round, l.type, l.playerId, l.amount, l.note);
      }
      for (const p of results.players) {
        if (p.isBot) continue;
        const guestId = params.guestIdFor(p.id);
        if (!guestId) continue;
        const isWinner = p.id === results.winnerId;
        const xpGained = xpForMatch(p as PlayerResult, isWinner);
        this.stmts.addXp.run(xpGained, guestId);
        const keys = evaluateAchievements(p, { isWinner, finalRivalBetrayedMe: params.rivalBetrayed(p.id) });
        const newAchievements: string[] = [];
        for (const key of keys) {
          const already = this.stmts.hasAchievement.get(guestId, key);
          if (!already) {
            this.stmts.insertAchievement.run(guestId, key, now);
            newAchievements.push(key);
          }
        }
        out[p.id] = { xpGained, newAchievements };
      }
    });
    tx();
    return out;
  }

  // ---------- leaderboards ----------
  leaderboard(period: 'daily' | 'weekly' | 'all', category: string): LeaderboardResponse {
    const since = period === 'daily' ? Date.now() - 24 * 3600 * 1000 : period === 'weekly' ? Date.now() - 7 * 24 * 3600 * 1000 : 0;
    const raw = this.db.prepare(`
      SELECT p.guest_id AS guestId, g.name AS name,
        COUNT(DISTINCT p.match_id) AS matches,
        COALESCE(SUM(p.secured), 0) AS total,
        COALESCE(MAX(p.secured), 0) AS best,
        COALESCE(SUM(p.betrayals_succeeded), 0) AS betrayals,
        COALESCE(SUM(p.cooperative), 0) AS coop,
        COALESCE(SUM(p.finalist), 0) AS finals,
        COALESCE(SUM(p.is_winner), 0) AS wins
      FROM match_players p
      JOIN matches m ON m.id = p.match_id
      JOIN guests g ON g.id = p.guest_id
      WHERE p.is_bot = 0 AND m.practice = 0 AND m.ranked = 1 AND m.ended_at >= ?
      GROUP BY p.guest_id, g.name
    `).all(since) as LeaderboardAggregate[];
    return shapeLeaderboard(period, category, raw);
  }

  // ---------- misc ----------
  saveReport(reporterId: string | null, targetName: string, reason: string, matchId: string | null) {
    this.stmts.insertReport.run(Date.now(), reporterId, targetName.slice(0, 40), reason.slice(0, 300), matchId);
  }

  recordAnalytics(name: string, guestId: string | null, meta: Record<string, unknown> | null, matchId: string | null = null) {
    this.stmts.insertAnalytics.run(name.slice(0, 60), guestId, matchId, meta ? JSON.stringify(meta).slice(0, 500) : null, Date.now());
  }

  counts() {
    const one = (sql: string) => (this.db.prepare(sql).get() as { c: number }).c;
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    return {
      matchesPlayedTotal: one('SELECT COUNT(*) AS c FROM matches'),
      matchesPlayedToday: (this.db.prepare('SELECT COUNT(*) AS c FROM matches WHERE ended_at >= ?').get(dayAgo) as { c: number }).c,
      competitiveMatchesTotal: one('SELECT COUNT(*) AS c FROM matches WHERE ranked = 1'),
      guestsTotal: one('SELECT COUNT(*) AS c FROM guests'),
    };
  }
}

export type { BotPersona };
