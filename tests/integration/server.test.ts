import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, TestClient, AutoPlayer } from './helpers';
import type { TrustNobodyServer } from '../../src/server/index';
import type { Store } from '../../src/server/db';
import { STARTING_POOL } from '../../src/engine/types';

let server: TrustNobodyServer;
let url: string;

beforeAll(async () => {
  ({ server, url } = await startTestServer());
});

afterAll(async () => {
  await server.close();
});

function track(clients: TestClient[]) {
  return clients;
}

async function newClient(name: string, character = Math.floor(Math.random() * 16)): Promise<TestClient> {
  const c = new TestClient(url);
  await c.auth(name);
  await c.setProfile(name, character);
  return c;
}

async function api(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(url + path, {
    method: opts.method || 'GET',
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { 'x-guest-token': opts.token } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: await res.json() as any };
}

// Conservation: starting pool + minted = secured + bonus + burned, so (secured + bonus + burned - minted) must equal the starting pool.
function totalPaidOut(r: { players: { secured: number; bonus: number }[]; burned: number; minted: number }): number {
  return r.players.reduce((s, p) => s + p.secured + p.bonus, 0) + r.burned - r.minted;
}

async function waitForResults(clients: TestClient[], timeoutMs = 120000, onTick?: () => void | Promise<void>) {
  const start = Date.now();
  for (;;) {
    if (onTick) await onTick();
    if (clients.every((c) => c.state?.results)) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error('match timeout: ' + clients.map((c) => `${c.state?.round.roundNumber}/${c.state?.step}/${c.state?.you?.submitted}`).join(' | '));
    }
    await new Promise((r) => setTimeout(r, 80));
  }
}

describe('REST API and guest identity', () => {
  it('creates guest sessions, persists profile and supports register/login', async () => {
    const health = await api('/api/health');
    expect(health.status).toBe(200);
    expect(health.json.ok).toBe(true);

    const stats = await api('/api/stats');
    expect(stats.json.ok).toBeUndefined();
    expect(typeof stats.json.onlineHumans).toBe('number');
    expect(typeof stats.json.liveMatches).toBe('number');

    const chars = await api('/api/characters');
    expect(chars.json.characters.length).toBe(16);

    const c = new TestClient(url);
    const auth = await c.auth('Alice');
    expect(auth.ok).toBe(true);
    expect(c.token.length).toBeGreaterThan(20);
    expect(c.profile.name).toBe('Alice');

    // unauthorized profile access
    const unauth = await api('/api/me');
    expect(unauth.status).toBe(401);

    const me = await api('/api/me', { token: c.token });
    expect(me.status).toBe(200);
    expect(me.json.profile.id).toBe(c.id);
    expect(me.json.profile.name).toBe('Alice');

    // register an optional account and login with it
    const reg = await api('/api/register', { method: 'POST', token: c.token, body: { username: 'alice_99', password: 'secret123' } });
    expect(reg.json.ok).toBe(true);
    const badReg = await api('/api/register', { method: 'POST', token: c.token, body: { username: 'alice_99', password: 'secret123' } });
    expect(badReg.json.ok).toBe(false);

    const login = await api('/api/login', { method: 'POST', body: { username: 'alice_99', password: 'secret123' } });
    expect(login.json.ok).toBe(true);
    expect(login.json.token).toBe(c.token);
    expect(login.json.profile.id).toBe(c.id);

    const badLogin = await api('/api/login', { method: 'POST', body: { username: 'alice_99', password: 'wrong' } });
    expect(badLogin.status).toBe(401);

    const lb = await api('/api/leaderboard?period=all&category=earnings');
    expect(lb.json.rows).toEqual([]);
    expect(lb.json.note).toBeTruthy();

    // a second connection with the same token restores the same guest (guest progress persists on device)
    const c2 = new TestClient(url);
    const auth2 = await c2.auth(undefined, c.token);
    expect(auth2.profile.id).toBe(c.id);
    expect(auth2.profile.name).toBe('Alice');
    c.close(); c2.close();
  });
});

describe('Private rooms, lobby controls and host migration', () => {
  it('creates a room with a six character code and invite link, joins by code, kicks, transfers host', async () => {
    const host = await newClient('Host', 1);
    const bob = await newClient('Bob', 2);
    const carol = await newClient('Carol', 3);
    const clients = track([host, bob, carol]);
    try {
      const created = await host.emit('room.create', { bots: true, durations: 'fast' });
      expect(created.ok).toBe(true);
      expect(created.code).toMatch(/^[A-Z2-9]{6}$/);
      expect(created.inviteUrl).toContain('/r/' + created.code);
      await host.waitFor(() => host.lobby?.status === 'lobby');
      expect(host.lobby!.members.length).toBe(1);
      expect(host.lobby!.you!.isHost).toBe(true);
      expect(host.lobby!.type).toBe('private');
      expect(host.lobby!.inviteUrl).toContain('/r/' + created.code);

      // join by code
      expect((await bob.emit('room.join', { code: created.code })).ok).toBe(true);
      expect((await carol.emit('room.join', { code: created.code.toLowerCase() })).ok).toBe(true);
      await host.waitFor(() => host.lobby?.members.length === 3);
      expect(host.lobby!.members.filter((m) => m.isHost).length).toBe(1);
      expect(host.lobby!.members.find((m) => m.isYou)!.name).toBe('Host');

      // bad code
      const dave = await newClient('Dave', 4);
      expect((await dave.emit('room.join', { code: 'ZZZZZZ' })).ok).toBe(false);
      dave.close();

      // non-host cannot change settings or start
      expect((await bob.emit('room.start')).error).toBe('host_only');
      expect((await bob.emit('room.setSettings', { bots: false })).error).toBe('host_only');
      expect((await host.emit('room.setSettings', { bots: false, durations: 'normal' })).ok).toBe(true);
      await host.waitFor(() => host.lobby?.settings.bots === false && host.lobby.settings.durations === 'normal');
      // starting without bots requires 10 humans
      const startFail = await host.emit('room.start');
      expect(startFail.ok).toBe(false);
      expect(startFail.error).toBe('need_ten_humans');
      await host.emit('room.setSettings', { bots: true, durations: 'fast' });
      await host.waitFor(() => host.lobby?.settings.bots === true);

      // host can kick a disruptive player before start
      expect((await bob.emit('room.kick', { playerId: carol.id })).error).toBe('host_only');
      expect((await host.emit('room.kick', { playerId: carol.id })).ok).toBe(true);
      await carol.waitFor(() => carol.kicked !== null);
      expect(carol.kicked.reason).toContain('host');
      await host.waitFor(() => host.lobby?.members.length === 2);
      expect((await carol.emit('room.join', { code: created.code })).error).toBe('kicked');
      carol.close();

      // host disconnects in lobby -> privileges migrate to the next connected player
      const hostToken = host.token;
      const hostId = host.id;
      host.close();
      await bob.waitFor(() => bob.lobby?.you?.isHost === true);
      expect(bob.lobby!.hostId).toBe(bob.id);

      // host reconnects with the token: game restores the seat, but host stays with Bob
      const hostAgain = new TestClient(url);
      const res = await hostAgain.auth(undefined, hostToken);
      expect(res.roomId).toBeTruthy();
      await bob.waitFor(() => bob.lobby?.members.length === 2 && bob.lobby.members.some((m) => m.id === hostId && m.connected));
      expect(bob.lobby!.hostId).toBe(bob.id);
      expect(bob.lobby!.members.find((m) => m.id === hostId)!.connected).toBe(true);

      // leaving the room transfers/deletes cleanly
      expect((await hostAgain.emit('room.leave')).ok).toBe(true);
      await bob.waitFor(() => bob.lobby?.members.length === 1);
      expect((await bob.emit('room.leave')).ok).toBe(true);
      expect(server.rooms.rooms.size).toBe(0);
      hostAgain.close();
    } finally {
      for (const c of clients) c.close();
    }
  }, 30000);
});

describe('Spectator mode, chat isolation and private information', () => {
  it('keeps unrevealed decisions secret, isolates chat channels and lets spectators watch', async () => {
    const a = await newClient('Alpha', 4);
    const b = await newClient('Bravo', 5);
    const watcher = await newClient('Watcher', 6);
    try {
      const created = await a.emit('room.create', { bots: true, durations: 'fast' });
      await b.emit('room.join', { code: created.code });
      await a.waitFor(() => a.lobby?.members.length === 2);
      expect((await a.emit('room.start')).ok).toBe(true);
      await a.waitFor(() => !!a.state && a.state.step !== 'results');
      expect(a.state!.players.filter((p) => p.isBot).length).toBe(8);

      // spectator joins an ongoing game through the invite code
      const joined = await watcher.emit('room.join', { code: created.code });
      expect(joined.ok).toBe(true);
      expect(joined.spectator).toBe(true);
      await watcher.waitFor(() => watcher.lobby?.you?.isSpectator === true && !!watcher.state);
      expect(watcher.state!.isSpectator).toBe(true);
      expect(watcher.state!.you).toBeNull();
      expect(watcher.state!.players.length).toBe(10);
      // spectators cannot act
      expect((await watcher.emit('match.action', { action: 25000 })).ok).toBe(false);

      // wait for round 1 decision phase
      await a.waitFor(() => a.state?.step === 'action' && !!a.state.you?.inputKind, 10000);
      expect(a.state!.you!.inputKind).toBe('greed');

      // Alpha locks $25,000; Bravo locks $0. Nobody else can see those numbers yet.
      expect((await a.emit('match.action', { action: 25000 })).ok).toBe(true);
      await a.waitFor(() => a.state?.you?.submitted === true);
      // duplicate identical event is idempotent; conflicting event is rejected
      const dup = await a.emit('match.action', { action: 25000 });
      expect(dup.ok).toBe(true);
      expect(dup.duplicate).toBe(true);
      const conflict = await a.emit('match.action', { action: 50000 });
      expect(conflict.ok).toBe(false);
      expect(conflict.error).toBe('already_submitted');

      await watcher.waitFor(() => watcher.state?.players.find((p) => p.id === a.id)?.locked === true);
      expect(watcher.state!.reveal).toBeNull();
      expect(watcher.state!.step).toBe('action');
      // spectator's state must not contain Alpha's unrevealed choice
      expect(JSON.stringify(watcher.state)).not.toContain('25000');
      // Bravo's view does not know Alpha's choice either, only that Alpha is locked
      expect(b.state!.you?.choice).toBeNull();
      expect(JSON.stringify(b.state)).not.toContain('25000');

      // invalid action values are rejected
      expect((await b.emit('match.action', { action: 33333 })).ok).toBe(false);
      expect((await b.emit('match.action', { action: 0 })).ok).toBe(true);
      await b.waitFor(() => b.state?.you?.submitted === true);

      // ---- chat isolation ----
      // spectator chat reaches spectators, not active players
      expect((await watcher.emit('chat.send', { channel: 'spectator', text: 'watching you all' })).ok).toBe(true);
      await watcher.waitFor(() => watcher.chats.some((m) => m.text === 'watching you all'));
      expect(a.chats.some((m) => m.text === 'watching you all')).toBe(false);
      expect(b.chats.some((m) => m.text === 'watching you all')).toBe(false);

      // active players cannot use spectator chat; spectators cannot use public chat
      expect((await a.emit('chat.send', { channel: 'spectator', text: 'peek' })).ok).toBe(false);
      expect((await watcher.emit('chat.send', { channel: 'public', text: 'peek' })).ok).toBe(false);

      // public chat reaches active players, not the spectator
      expect((await a.emit('chat.send', { channel: 'public', text: 'good luck table' })).ok).toBe(true);
      await b.waitFor(() => b.chats.some((m) => m.text === 'good luck table'));
      expect(watcher.chats.some((m) => m.text === 'good luck table')).toBe(false);

      // pair chat is rejected when no pair exists, and delivered only to the pair later
      expect((await a.emit('chat.send', { channel: 'pair', text: 'too early' })).ok).toBe(false);

      // chat rate limiting
      let limited = false;
      for (let i = 0; i < 10; i++) {
        const r = await a.emit('chat.send', { channel: 'public', text: 'spam ' + i });
        if (!r.ok) { limited = true; break; }
      }
      expect(limited).toBe(true);
      expect(JSON.stringify(a.state)).not.toContain('spam 1');
    } finally {
      a.close(); b.close(); watcher.close();
    }
  }, 45000);
});

describe('Full private match with humans + bots, persistence and rematch', () => {
  it('plays a complete match through the network, persists stats and achievements, and rematches', async () => {
    const host = await newClient('Host', 7);
    const guest = await newClient('Guest', 8);
    const autoHost = new AutoPlayer(host, 11);
    const autoGuest = new AutoPlayer(guest, 22);
    let pairChatSent = false;
    let sawPairChat = false;
    try {
      const created = await host.emit('room.create', { bots: true, durations: 'fast' });
      await guest.emit('room.join', { code: created.code });
      await host.waitFor(() => host.lobby?.members.length === 2);
      expect((await host.emit('room.start')).ok).toBe(true);
      await host.waitFor(() => !!host.state && !!guest.state);
      expect(host.state!.players.length).toBe(10);
      expect(host.state!.players.filter((p) => p.isBot).length).toBe(8);
      expect(guest.state!.players.length).toBe(10);

      autoHost.start();
      autoGuest.start();

      await waitForResults([host, guest], 120000, async () => {
        // private negotiation in the betrayal round: send a partner message once
        if (!pairChatSent && host.state?.round.kind === 'betrayal' && host.state.step === 'action' && host.state.you?.partnerId) {
          pairChatSent = true;
          const r = await host.emit('chat.send', { channel: 'pair', text: 'secret deal, partner only' });
          if (r.ok) {
            const partnerId = host.state.you.partnerId;
            if (partnerId === guest.id) {
              await guest.waitFor(() => guest.chats.some((m) => m.text === 'secret deal, partner only'), 3000).catch(() => {});
              sawPairChat = true;
            }
          }
        }
      });
      autoHost.stop();
      autoGuest.stop();
      expect(pairChatSent).toBe(true);
      void sawPairChat;
      // partner-only message must not leak into public/spectator chat history
      expect(JSON.stringify(host.state)).not.toContain('secret deal, partner only');

      const results = host.state!.results!;
      expect(results.players.length).toBe(10);
      expect(results.finalists.length).toBe(2);
      expect(results.humanCount).toBe(2);
      expect(results.botCount).toBe(8);
      expect(results.practice).toBe(false);
      expect(results.ranked).toBe(false); // private match is never on the competitive leaderboard
      expect(totalPaidOut(results)).toBe(STARTING_POOL);
      expect(results.minted).toBeGreaterThanOrEqual(0);
      expect(results.timeline.length).toBeGreaterThanOrEqual(9);
      // both clients see the same results
      expect(guest.state!.results!.winnerId).toBe(results.winnerId);
      const myResult = results.players.find((p) => p.id === host.id)!;
      expect(myResult.personality.title).toBeTruthy();
      expect(myResult.personality.sentence).toContain('$');

      // persistence: profile stats, XP, achievements
      await new Promise((r) => setTimeout(r, 200));
      const me: any = await api('/api/me', { token: host.token });
      expect(me.json.profile.stats.matches).toBe(1);
      expect(me.json.profile.stats.totalSecured).toBe(myResult.secured);
      expect(me.json.profile.xp).toBeGreaterThan(0);
      expect(me.json.profile.level).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(me.json.profile.achievements)).toBe(true);
      const guestMe: any = await api('/api/me', { token: guest.token });
      expect(guestMe.json.profile.stats.matches).toBe(1);

      // DB checks: match row, 10 participant rows, ledger with conservation
      const db = (server.store as Store).db;
      const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(results.matchId) as any;
      expect(matchRow).toBeTruthy();
      expect(matchRow.human_count).toBe(2);
      expect(matchRow.ranked).toBe(0);
      const parts = db.prepare('SELECT * FROM match_players WHERE match_id = ?').all(results.matchId) as any[];
      expect(parts.length).toBe(10);
      expect(parts.filter((p) => p.guest_id !== null).length).toBe(2);
      const ledger = db.prepare('SELECT type, amount FROM ledger WHERE match_id = ?').all(results.matchId) as any[];
      expect(ledger.length).toBeGreaterThan(0);
      expect(ledger.every((l) => l.amount > 0 && Number.isInteger(l.amount))).toBe(true);

      // private match did not touch the competitive leaderboard
      const lb: any = await api('/api/leaderboard?period=all&category=earnings');
      expect(lb.json.rows.length).toBe(0);

      // rematch reopens the same private room as a lobby with the same members
      const rm = await host.emit('room.rematch');
      expect(rm.ok).toBe(true);
      await host.waitFor(() => host.lobby?.status === 'lobby' && host.lobby.members.length === 2);
      await guest.waitFor(() => guest.lobby?.status === 'lobby' && guest.lobby.members.length === 2);
      expect(host.lobby!.type).toBe('private');
      expect(host.lobby!.code).toBe(created.code);
      expect(host.lobby!.hostId).toBe(host.id);

      await host.emit('room.leave');
      await guest.emit('room.leave');
    } finally {
      autoHost.stop(); autoGuest.stop(); host.close(); guest.close();
    }
  }, 150000);
});

describe('Disconnect, caretaker bot and reconnection', () => {
  it('keeps the match running for a disconnected player and restores their seat on reconnect', async () => {
    const host = await newClient('Stay', 9);
    const leaver = await newClient('Drop', 10);
    const autoHost = new AutoPlayer(host, 31);
    try {
      const created = await host.emit('room.create', { bots: true, durations: 'fast' });
      await leaver.emit('room.join', { code: created.code });
      await host.waitFor(() => host.lobby?.members.length === 2);
      expect((await host.emit('room.start')).ok).toBe(true);
      await host.waitFor(() => !!host.state && host.state.you?.inputKind !== null);
      autoHost.start();

      const leaverId = leaver.id;
      const leaverToken = leaver.token;
      leaver.close();
      // the server marks the player disconnected
      await host.waitFor(() => host.state?.players.find((p) => p.id === leaverId)?.connected === false, 5000);

      // the match keeps advancing without them: round 2 starts (caretaker bot took over)
      await host.waitFor(() => host.state!.round.roundNumber >= 2 || host.state!.step === 'results', 20000);
      expect(host.state!.results || host.state!.round.roundNumber >= 2).toBeTruthy();

      // reconnect with the secure session token and resume the same seat
      const back = new TestClient(url);
      const res = await back.auth(undefined, leaverToken);
      expect(res.roomId).toBeTruthy();
      expect(res.match).toBeTruthy();
      await host.waitFor(() => host.state?.players.find((p) => p.id === leaverId)?.connected === true, 5000);
      expect(back.state!.you?.id).toBe(leaverId);

      // the restored player can submit again in the next decision window
      let submitted = false;
      const start = Date.now();
      while (Date.now() - start < 15000 && !submitted) {
        const st = back.state;
        if (st && st.you?.inputKind && st.you.active && !st.you.submitted && st.inputKind !== 'final') {
          // wait until host has submitted too, then act
          const ik = st.you.inputKind;
          const action = ik === 'vote2' ? st.players.filter((p) => !p.eliminated && p.id !== leaverId).slice(0, 2).map((p) => p.id)
            : ik === 'greed' ? 0
              : ik === 'sacrifice' ? 'stay'
                : ik === 'auction' || ik === 'rebid' ? { power: st.you.rebidPower ?? 'immunity', amount: 0 }
                  : ik === 'betrayal' ? 'share'
                    : ik === 'vote1' ? (st.round.eligible.find((id) => id !== leaverId) ?? null)
                      : null;
          if (action !== null) {
            const r = await back.emit('match.action', { action });
            if (r.ok) { submitted = true; break; }
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(submitted).toBe(true);
      back.close();
    } finally {
      autoHost.stop(); host.close(); leaver.close();
    }
  }, 60000);
});

describe('Quick Play matchmaking and concurrent practice match', () => {
  it('auto-starts Quick Play with bots after the short wait and runs an independent practice match at the same time', async () => {
    const quick = await newClient('QuickPlayer', 11);
    const practice = await newClient('SoloPlayer', 12);
    const autoQuick = new AutoPlayer(quick, 41);
    const autoPractice = new AutoPlayer(practice, 42);
    try {
      const qp = await quick.emit('quick.play');
      expect(qp.ok).toBe(true);
      expect(qp.roomId).toBeTruthy();
      const startedAt = Date.now();
      await quick.waitFor(() => quick.lobby?.status === 'lobby');
      expect(quick.lobby!.type).toBe('quick');

      // practice starts immediately with 9 bots
      const pr = await practice.emit('practice.start');
      expect(pr.ok).toBe(true);
      await practice.waitFor(() => !!practice.state);
      expect(practice.state!.mode).toBe('practice');
      expect(practice.state!.practice).toBe(true);
      expect(practice.state!.players.filter((p) => p.isBot).length).toBe(9);
      expect(practice.state!.players.filter((p) => !p.isBot).length).toBe(1);

      // quick play fills with bots after the configured wait (400ms in tests) and begins automatically
      await quick.waitFor(() => !!quick.state && quick.state.mode === 'quick', 10000);
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(quick.state!.players.length).toBe(10);
      expect(quick.state!.players.filter((p) => p.isBot).length).toBe(9);
      expect(quick.state!.players.filter((p) => !p.isBot).length).toBe(1);

      autoQuick.start();
      autoPractice.start();
      await waitForResults([quick, practice], 120000);
      autoQuick.stop(); autoPractice.stop();

      const qr = quick.state!.results!;
      const prr = practice.state!.results!;
      expect(qr.matchId).not.toBe(prr.matchId);
      expect(qr.players.length).toBe(10);
      expect(prr.players.length).toBe(10);
      expect(prr.practice).toBe(true);
      expect(qr.ranked).toBe(false); // 1 human is below the 5-human competitive threshold
      expect(totalPaidOut(qr)).toBe(STARTING_POOL);
      expect(totalPaidOut(prr)).toBe(STARTING_POOL);
      expect(qr.players.filter((p) => p.finalist).length).toBe(2);
      expect(prr.players.filter((p) => p.finalist).length).toBe(2);

      // practice matches never affect leaderboards or "ranked" stats
      const me: any = await api('/api/me', { token: practice.token });
      expect(me.json.profile.stats.matches).toBe(1);
      expect(me.json.profile.stats.rankedMatches).toBe(0);
      const lb: any = await api('/api/leaderboard?period=all&category=earnings');
      expect(lb.json.rows.length).toBe(0);

      const stats: any = await api('/api/stats');
      expect(stats.json.matchesPlayedTotal).toBeGreaterThanOrEqual(2);

      await quick.emit('room.leave');
      await practice.emit('room.leave');
    } finally {
      autoQuick.stop(); autoPractice.stop(); quick.close(); practice.close();
    }
  }, 150000);
});

describe('Competitive leaderboards (Quick Play with five or more humans)', () => {
  it('marks a five-human Quick Play match as ranked, updates ranked stats and fills leaderboards', async () => {
    const names = ['Ranked One', 'Ranked Two', 'Ranked Three', 'Ranked Four', 'Ranked Five'];
    const clients: TestClient[] = [];
    const autos: AutoPlayer[] = [];
    try {
      for (let i = 0; i < names.length; i++) {
        const c = await newClient(names[i], i + 1);
        clients.push(c);
        autos.push(new AutoPlayer(c, 60 + i));
      }
      for (const c of clients) expect((await c.emit('quick.play')).ok).toBe(true);
      for (const c of clients) await c.waitFor(() => !!c.state && c.state.mode === 'quick', 10000);
      for (const c of clients) {
        expect(c.state!.players.filter((p) => !p.isBot).length).toBe(5);
        expect(c.state!.players.filter((p) => p.isBot).length).toBe(5);
      }
      for (const a of autos) a.start();
      await waitForResults(clients, 120000);
      for (const a of autos) a.stop();

      const results = clients[0].state!.results!;
      expect(results.ranked).toBe(true);
      expect(results.humanCount).toBe(5);
      expect(results.botCount).toBe(5);
      expect(totalPaidOut(results)).toBe(STARTING_POOL);
      for (const c of clients) expect(c.state!.results!.matchId).toBe(results.matchId);

      const me: any = await api('/api/me', { token: clients[0].token });
      expect(me.json.profile.stats.matches).toBe(1);
      expect(me.json.profile.stats.rankedMatches).toBe(1);

      const earners = results.players.filter((p) => !p.isBot && p.secured > 0);
      for (const period of ['daily', 'weekly', 'all']) {
        const lb: any = await api(`/api/leaderboard?period=${period}&category=earnings`);
        expect(lb.status).toBe(200);
        expect(lb.json.rows.map((r: any) => r.rank)).toEqual(lb.json.rows.map((_: any, i: number) => i + 1));
        for (const row of lb.json.rows) expect(names).toContain(row.name);
        expect(lb.json.rows.length).toBe(earners.length);
        for (const p of earners) expect(lb.json.rows.some((r: any) => r.name === p.name && r.value === p.secured)).toBe(true);
      }
      for (const category of ['single', 'betrayals', 'cooperative', 'finalist_rate']) {
        const lb: any = await api(`/api/leaderboard?period=all&category=${category}`);
        expect(lb.status).toBe(200);
        expect(Array.isArray(lb.json.rows)).toBe(true);
        for (const row of lb.json.rows) expect(names).toContain(row.name);
      }
    } finally {
      for (const a of autos) a.stop();
      for (const c of clients) c.close();
    }
  }, 150000);
});
