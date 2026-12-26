// Deployment drain: stop new matches while existing matches finish, allow
// reconnecting players to return to their seats, keep the internal endpoints
// protected, and resume after a cancelled deployment.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, TestClient, AutoPlayer } from './helpers';
import type { TrustNobodyServer } from '../../src/server/index';

const TOKEN = 'test-deploy-token-0123456789abcdef0123456789abcdef';
let server: TrustNobodyServer;
let url: string;

beforeAll(async () => {
  ({ server, url } = await startTestServer({ deployToken: TOKEN }));
});

afterAll(async () => {
  await server.close();
});

const internal = (method: string, path: string, headers: Record<string, string> = {}) =>
  fetch(url + path, { method, headers });

async function status() {
  const res = await fetch(url + '/api/internal/status', { headers: { 'x-deploy-token': TOKEN } });
  expect(res.status).toBe(200);
  return res.json() as Promise<{ draining: boolean; activeMatches: number; lobbies: number }>;
}

describe('Deployment draining and internal controls', () => {
  it('rejects internal requests without the secret token or with proxy headers', async () => {
    expect((await internal('POST', '/api/internal/drain')).status).toBe(403);
    expect((await fetch(url + '/api/internal/status', { headers: { 'x-deploy-token': 'wrong' } })).status).toBe(403);
    // Caddy adds X-Forwarded-For for public traffic. Even a valid token is refused then.
    expect((await internal('POST', '/api/internal/drain', {
      'x-deploy-token': TOKEN, 'x-forwarded-for': '203.0.113.9',
    })).status).toBe(403);
    expect((await internal('GET', '/api/internal/status', { 'x-deploy-token': TOKEN })).status).toBe(200);
  });

  it('reports readiness, the running release and draining state on /api/health', async () => {
    const res = await fetch(url + '/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json() as { ok: boolean; ready: boolean; database: string; draining: boolean; release: string | null };
    expect(body.ok).toBe(true);
    expect(body.ready).toBe(true);
    expect(body.database).toBe('ok');
    expect(body.draining).toBe(false);
    expect(body).toHaveProperty('release');
    expect(body.release === null || /^[0-9a-f]{40}$/.test(body.release)).toBe(true);
  });

  it('returns 404 for internal endpoints when no deploy token is configured', async () => {
    const { server: s, url: u } = await startTestServer({ deployToken: '' });
    try {
      const res = await fetch(u + '/api/internal/status', { headers: { 'x-deploy-token': TOKEN } });
      expect(res.status).toBe(404);
    } finally {
      await s.close();
    }
  });

  it('blocks new matches, lets the running match finish and a player reconnect, then resumes', async () => {
    const player = new TestClient(url);
    await player.auth('Drain Player');
    await player.setProfile('Drain Player', 1);
    const started = await player.emit('practice.start');
    expect(started.ok).toBe(true);
    await player.waitFor(() => !!player.state && player.state.step !== 'results', 10000, 'match running');

    // A private lobby created before the drain cannot start a new match during it.
    const host = new TestClient(url);
    await host.auth('Drain Host');
    const lobby = await host.emit('room.create', { bots: true, durations: 'fast' });
    expect(lobby.ok).toBe(true);

    const drained = await internal('POST', '/api/internal/drain', { 'x-deploy-token': TOKEN });
    expect(drained.status).toBe(200);
    const d = await drained.json() as { draining: boolean; activeMatches: number };
    expect(d.draining).toBe(true);
    expect(d.activeMatches).toBeGreaterThanOrEqual(1);

    // New matches and new lobby joins are rejected.
    const newcomer = new TestClient(url);
    await newcomer.auth('Drain Newcomer');
    expect((await newcomer.emit('practice.start')).error).toBe('server_draining');
    expect((await newcomer.emit('quick.play')).error).toBe('server_draining');
    expect((await newcomer.emit('room.create', {})).error).toBe('server_draining');
    expect((await newcomer.emit('room.join', { code: lobby.code })).error).toBe('server_draining');
    expect((await host.emit('room.start')).error).toBe('server_draining');

    // The existing match keeps running: a disconnected player reconnects and finishes.
    player.close();
    const returned = new TestClient(url);
    const auth = await returned.auth(undefined, player.token);
    expect(auth.ok).toBe(true);
    expect(returned.state?.you?.id).toBe(player.id);
    const auto = new AutoPlayer(returned, 5);
    auto.start();
    try {
      await returned.waitFor(() => returned.state?.step === 'results', 60000, 'drain match results');
    } finally {
      auto.stop();
    }

    // Active matches fall to zero; the deployment script can now restart safely.
    let zero = false;
    for (let i = 0; i < 40; i++) {
      const s = await status();
      if (s.activeMatches === 0) { zero = true; break; }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(zero).toBe(true);

    // A cancelled deployment resumes normal matchmaking.
    const cancelled = await internal('POST', '/api/internal/drain/cancel', { 'x-deploy-token': TOKEN });
    expect(cancelled.status).toBe(200);
    expect((await cancelled.json() as { draining: boolean }).draining).toBe(false);
    const fresh = new TestClient(url);
    await fresh.auth('Drain Fresh');
    expect((await fresh.emit('practice.start')).ok).toBe(true);

    returned.close();
    host.close();
    newcomer.close();
    fresh.close();
  });
});
