// PostgreSQL store checks. Skipped unless TEST_DATABASE_URL points to a
// disposable PostgreSQL database (for example a local cluster or a Supabase
// test project). Tables are created by PgStore itself.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { PgStore } from '../../src/server/pgStore';
import { startTestServer, TestClient } from './helpers';

const testUrl = process.env.TEST_DATABASE_URL || '';
const suite = testUrl ? describe : describe.skip;

function playerRow(id: string, name: string, over: Record<string, unknown> = {}) {
  return {
    id, name, character: 0, isBot: false, persona: 'strategic', rank: 2, secured: 0, eliminatedRound: 3, roundsSurvived: 3,
    betrayals: 0, betrayalsSucceeded: 0, betrayedBy: 0, votesReceived: 0, cooperative: 0, finalist: false,
    finalDecision: null, personality: { key: 'strategic', title: 'The Strategist', sentence: 'Test sentence.' },
    bonus: 0, objective: { key: 'loyalist', achieved: true }, ...over,
  };
}

suite('PostgreSQL store (Supabase adapter)', () => {
  let store: PgStore;
  const rawPool = () => (store as unknown as { pool: Pool }).pool;

  beforeAll(async () => {
    store = new PgStore(testUrl, process.env.TEST_DATABASE_SSL || 'auto', process.env.TEST_DATABASE_SSL_CA || '');
    await store.init();
    await rawPool().query('TRUNCATE guests, matches, match_players, ledger, achievements, reports, analytics RESTART IDENTITY');
  });

  afterAll(async () => {
    await store.close();
  });

  it('creates the schema once and enables row level security on every table', async () => {
    await store.init(); // second run is idempotent
    const res = await rawPool().query(
      "SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('guests','matches','match_players','ledger','achievements','reports','analytics')",
    );
    expect(res.rows.length).toBe(7);
    expect(res.rows.every((r) => r.relrowsecurity === true)).toBe(true);
  });

  it('creates guests, restores sessions by token and updates profiles', async () => {
    const guest = await store.createGuest('Ada');
    expect(guest.id).toMatch(/^g_/);
    expect(guest.xp).toBe(0);
    expect((await store.guestByToken(guest.token))?.id).toBe(guest.id);
    expect(await store.guestByToken('missing')).toBeNull();
    expect(await store.guestById('g_missing')).toBeNull();
    await store.setGuestName(guest.id, 'AdaLovelace');
    await store.touchGuest(guest.id);
    expect((await store.guestById(guest.id))?.name).toBe('AdaLovelace');
    const profile = await store.getProfile(guest.id);
    expect(profile?.name).toBe('AdaLovelace');
    expect(profile?.level).toBe(1);
    expect(profile?.stats.matches).toBe(0);
    expect(await store.getProfile('g_missing')).toBeNull();
  });

  it('registers and logs in accounts with hashed passwords', async () => {
    const guest = await store.createGuest('Bob');
    expect(await store.registerAccount(guest.id, 'bobby', 'secret123')).toEqual({ ok: true });
    expect(await store.registerAccount(guest.id, 'other', 'secret123')).toEqual({ ok: false, error: 'already_registered' });
    const guest2 = await store.createGuest('Bob Two');
    expect(await store.registerAccount(guest2.id, 'bobby', 'secret123')).toEqual({ ok: false, error: 'username_taken' });
    const login = await store.loginAccount('bobby', 'secret123');
    expect(login?.id).toBe(guest.id);
    expect(login?.pass_hash).not.toContain('secret123');
    expect(await store.loginAccount('bobby', 'wrong')).toBeNull();
    expect((await store.getProfile(guest.id))?.username).toBe('bobby');
  });

  it('records a match in one transaction: XP, achievements, stats, leaderboards and counts', async () => {
    const a = await store.createGuest('Alice');
    const b = await store.createGuest('Bobby');
    const now = Date.now();
    const results: any = {
      matchId: 'm_pg_test_serious',
      mode: 'quick', practice: false, ranked: true,
      startedAt: now - 60000, endedAt: now, durationMs: 60000, winnerId: a.id,
      humanCount: 2, botCount: 0, burned: 0, minted: 0,
      players: [
        playerRow(a.id, 'Alice', { rank: 1, secured: 120000, eliminatedRound: null, roundsSurvived: 10, finalist: true, finalDecision: 'steal', cooperative: 1 }),
        playerRow(b.id, 'Bobby', { rank: 2, eliminatedRound: null, roundsSurvived: 10, finalist: true, finalDecision: 'split' }),
      ],
    };
    const ledger: any = [{ round: 1, type: 'payout', playerId: a.id, amount: 120000, note: null }];
    const out = await store.recordMatch({
      roomCode: null, results, ledger,
      guestIdFor: (pid) => (pid === a.id || pid === b.id ? pid : null),
      rivalBetrayed: () => false,
    });
    expect(out[a.id].xpGained).toBeGreaterThan(0);
    expect(out[b.id].xpGained).toBeGreaterThan(0);
    expect(out[a.id].newAchievements).toContain('final_survivor');

    const profile = (await store.getProfile(a.id))!;
    expect(profile.xp).toBe(out[a.id].xpGained);
    expect(profile.stats.matches).toBe(1);
    expect(profile.stats.rankedMatches).toBe(1);
    expect(profile.stats.wins).toBe(1);
    expect(profile.stats.totalSecured).toBe(120000);
    expect(profile.stats.bestSecured).toBe(120000);
    expect(profile.achievements).toContain('final_survivor');

    const lb = await store.leaderboard('all', 'earnings');
    expect(lb.rows.length).toBe(1);
    expect(lb.rows[0]).toMatchObject({ rank: 1, name: 'Alice', value: 120000, matches: 1 });
    for (const period of ['daily', 'weekly', 'all'] as const) {
      expect((await store.leaderboard(period, 'single')).rows[0].value).toBe(120000);
    }
    expect((await store.leaderboard('all', 'finalist_rate')).rows.length).toBe(0); // needs 3+ ranked matches

    // A practice match is stored but never reaches the ranked leaderboard.
    const practice: any = {
      ...results, matchId: 'm_pg_test_practice', mode: 'practice', practice: true, ranked: false, winnerId: b.id,
      players: [
        playerRow(a.id, 'Alice', { roundsSurvived: 2 }),
        playerRow(b.id, 'Bobby', { rank: 1, roundsSurvived: 2, finalist: true }),
      ],
    };
    await store.recordMatch({
      roomCode: null, results: practice, ledger: [],
      guestIdFor: (pid) => (pid === a.id || pid === b.id ? pid : null),
      rivalBetrayed: () => false,
    });
    expect((await store.leaderboard('all', 'earnings')).rows.length).toBe(1);
    expect((await store.getProfile(b.id))!.stats.matches).toBe(2);
    expect((await store.getProfile(b.id))!.stats.rankedMatches).toBe(1);

    // Rows are in the database as expected.
    const matchRows = await rawPool().query('SELECT winner_name, human_count, ranked FROM matches WHERE id = $1', ['m_pg_test_serious']);
    expect(matchRows.rows[0]).toEqual({ winner_name: 'Alice', human_count: 2, ranked: 1 });
    const led = await rawPool().query('SELECT COUNT(*)::int AS c FROM ledger WHERE match_id = $1', ['m_pg_test_serious']);
    expect(led.rows[0].c).toBe(1);

    const counts = await store.counts();
    expect(counts.matchesPlayedTotal).toBe(2);
    expect(counts.matchesPlayedToday).toBe(2);
    expect(counts.competitiveMatchesTotal).toBe(1);
    expect(counts.guestsTotal).toBeGreaterThanOrEqual(3);

    await store.saveReport(a.id, 'Bobby', 'test report', results.matchId);
    await store.recordAnalytics('page_view', a.id, { source: 'test' }, results.matchId);
    const reportRows = await rawPool().query('SELECT COUNT(*)::int AS c FROM reports');
    expect(reportRows.rows[0].c).toBe(1);
    const analyticsRows = await rawPool().query('SELECT COUNT(*)::int AS c FROM analytics WHERE name = $1', ['page_view']);
    expect(analyticsRows.rows[0].c).toBe(1);
  });

  it('runs the real server against PostgreSQL (auth, REST, reconnect with the same token)', async () => {
    const { server, url } = await startTestServer({ databaseUrl: testUrl });
    const client = new TestClient(url);
    const again = new TestClient(url);
    try {
      const auth = await client.auth('PgPlayer');
      expect(auth.ok).toBe(true);
      await client.setProfile('PgPlayer', 3);
      const meRes = await fetch(url + '/api/me', { headers: { 'x-guest-token': client.token } });
      const me: any = await meRes.json();
      expect(me.ok).toBe(true);
      expect(me.profile.name).toBe('PgPlayer');
      const stats: any = await (await fetch(url + '/api/stats')).json();
      expect(typeof stats.matchesPlayedTotal).toBe('number');
      expect(stats.matchesPlayedTotal).toBeGreaterThanOrEqual(2);
      const lb: any = await (await fetch(url + '/api/leaderboard?period=all&category=earnings')).json();
      expect(lb.rows.some((r: any) => r.name === 'Alice' && r.value === 120000)).toBe(true);
      // A new socket that presents the same token restores the stored profile.
      const reauth = await again.auth(undefined, client.token);
      expect(reauth.profile.id).toBe(client.id);
      expect(reauth.profile.name).toBe('PgPlayer');
    } finally {
      client.close();
      again.close();
      await server.close();
    }
  });
});
