// Socket.IO client helper for E2E tests that need many coordinated human
// clients (10 simulated humans) and deterministic final outcomes.
import { io, type Socket } from 'socket.io-client';

export class SockClient {
  socket: Socket;
  id = '';
  token = '';
  name = '';
  state: any = null;
  lobby: any = null;
  results: any = null;
  profile: any = null;
  private waiters: (() => void)[] = [];

  constructor(private url: string) {
    this.socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 5000 });
    this.socket.on('state', (v: any) => {
      this.state = v;
      if (v?.results) this.results = v.results;
      this.notify();
    });
    this.socket.on('room', (v: any) => { this.lobby = v; this.notify(); });
    this.socket.on('profile', (p: any) => { this.profile = p; });
  }

  private notify() { for (const w of this.waiters.splice(0)) w(); }

  emit(event: string, payload: any = {}): Promise<any> {
    return this.socket.timeout(5000).emitWithAck(event, payload).catch((e: Error) => ({ ok: false, error: 'timeout:' + e.message }));
  }

  async connect() {
    if (this.socket.connected) return;
    await new Promise<void>((resolve, reject) => {
      this.socket.once('connect', () => resolve());
      this.socket.once('connect_error', (e) => reject(e));
    });
  }

  async init(name: string, character: number) {
    await this.connect();
    const a = await this.emit('auth', { name });
    if (!a?.ok) throw new Error('auth failed: ' + a?.error);
    this.id = a.profile.id;
    this.token = a.token;
    this.name = name;
    const p = await this.emit('profile.set', { name, character });
    if (!p?.ok) throw new Error('profile.set failed: ' + p?.error);
    return a;
  }

  async waitFor(pred: () => boolean, timeoutMs = 90000, label = 'condition') {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > timeoutMs) {
        throw new Error(`sock waitFor timeout: ${label} | step=${this.state?.step} round=${this.state?.round?.roundNumber} kind=${this.state?.round?.kind}`);
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 40);
        this.waiters.push(() => { clearTimeout(t); resolve(); });
      });
    }
  }

  close() { this.socket.removeAllListeners(); this.socket.disconnect(); }
}

export type FinalPlan = 'steal-steal' | 'split-split';

// Ten coordinated human clients play a private room with bots disabled.
// Elimination targets are scripted, but Protector shields and the Traitor roll may
// change identities; assertions in the tests are structural, not name-specific.
export async function runScriptedMatch(url: string, plan: FinalPlan) {
  const clients: SockClient[] = [];
  for (let i = 0; i < 10; i++) {
    const c = new SockClient(url);
    await c.init(`P${i + 1}`, i);
    clients.push(c);
  }
  const finish = () => { for (const c of clients) c.close(); };
  try {
    const created = await clients[0].emit('room.create', { bots: false, durations: 'fast' });
    if (!created?.ok) throw new Error('room.create failed: ' + created?.error);
    for (let i = 1; i < 10; i++) {
      const j = await clients[i].emit('room.join', { code: created.code });
      if (!j?.ok) throw new Error(`room.join failed for P${i + 1}: ${j?.error}`);
    }
    await clients[0].waitFor(() => clients.every((c) => c.lobby?.status === 'lobby' && c.lobby?.members?.length === 10), 10000, 'lobby with 10 humans');
    const started = await clients[0].emit('room.start');
    if (!started?.ok) throw new Error('room.start failed: ' + started?.error);

    const elimPlan: Record<number, string[]> = { 3: ['P9', 'P10'], 5: ['P7', 'P8'], 7: ['P5', 'P6'] };
    const inFlight = new Set<string>();

    const actionFor = (c: SockClient, st: any, ik: string): any => {
      const byName = (n: string) => st.players.find((p: any) => p.name === n);
      switch (ik) {
        case 'greed': return 0;
        case 'betrayal': return 'share';
        case 'sacrifice': return 'stay';
        // All four finalists bid the same $1,000 on Immunity -> sealed rebid -> random winner;
        // every bidder keeps enough money and the pool gains exactly $1,000.
        case 'auction': return { power: 'immunity', amount: 1000 };
        case 'rebid': return { power: st.you?.rebidPower ?? 'immunity', amount: 1000 };
        case 'vote2': {
          const targets: string[] = elimPlan[st.round.roundNumber] || [];
          const picks = targets.filter((n) => byName(n) && byName(n).id !== c.id);
          for (const p of st.players) {
            if (picks.length >= 2) break;
            if (!p.eliminated && p.id !== c.id && !picks.includes(p.name)) picks.push(p.name);
          }
          return picks.slice(0, 2).map((n) => byName(n).id);
        }
        case 'vote1': {
          const elig: string[] = (st.round.eligible || []).filter((id: string) => id !== c.id);
          if (elig.length === 0) return null;
          if (st.round.kind === 'finalJudgment') {
            // Everyone piles onto P2 when possible, otherwise the first eligible player.
            const p2 = byName('P2');
            if (p2 && elig.includes(p2.id)) return p2.id;
          }
          return elig[0];
        }
        case 'runoff': {
          const tied = st.players.filter((p: any) => st.round.tied.includes(p.id) && p.id !== c.id);
          const pref = tied.find((p: any) => p.name === 'P2');
          return (pref || tied[0])?.id;
        }
        case 'final':
          return plan === 'steal-steal' ? 'steal' : 'split';
        default: return null;
      }
    };

    const timer = setInterval(() => {
      for (const c of clients) {
        const st = c.state;
        if (!st || !st.you || st.you.submitted || !st.you.inputKind || st.step === 'results' || st.step === 'reveal' || st.step === 'intro') continue;
        const ik: string = st.you.inputKind;
        const key = `${st.matchId}:${st.round.roundNumber}:${st.step}:${ik}:${c.id}`;
        if (inFlight.has(key)) continue;
        const action = actionFor(c, st, ik);
        if (action === null || action === undefined) continue;
        if (Array.isArray(action) && (action.length < (ik === 'vote2' ? 2 : 1) || action.some((x) => !x))) continue;
        inFlight.add(key);
        void c.emit('match.action', { action }).then((res) => { if (!res?.ok) inFlight.delete(key); });
      }
    }, 35);

    try {
      await clients[0].waitFor(() => clients.every((c) => !!c.results), 120000, `${plan} match results`);
    } finally {
      clearInterval(timer);
    }
    return { results: clients[0].results, clients, ids: clients.map((c) => c.id) };
  } finally {
    finish();
  }
}
