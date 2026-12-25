import { io as ioClient, type Socket } from 'socket.io-client';
import { Rng } from '../../src/engine/rng';
import { chooseBotAction } from '../../src/bots/bot';
import type { BotPersona, PublicState } from '../../src/engine/types';
import type { ChatMessage, LobbyView } from '../../src/shared/protocol';
import { buildServer, type TrustNobodyServer } from '../../src/server/index';

export async function startTestServer(overrides: Record<string, unknown> = {}): Promise<{ server: TrustNobodyServer; url: string }> {
  const server = await buildServer({
    port: 0,
    host: '127.0.0.1',
    publicUrl: 'http://localhost:5173',
    allowedOrigins: '*',
    databasePath: ':memory:',
    databaseUrl: '',
    analyticsEnabled: true,
    quickFillWaitMs: 400,
    disconnectGraceMs: 600,
    roomTtlMs: 60000,
    lobbyDisconnectGraceMs: 5000,
    roomMax: 100,
    fastMatches: true,
    ...overrides,
  } as any);
  const { port, url } = await server.listen();
  return { server, url };
}

export class TestClient {
  socket: Socket;
  id = '';
  token = '';
  name = '';
  profile: any = null;
  lobby: LobbyView | null = null;
  state: PublicState | null = null;
  chats: ChatMessage[] = [];
  typings: any[] = [];
  toasts: any[] = [];
  kicked: any = null;
  private waiters: (() => void)[] = [];

  constructor(private url: string) {
    this.socket = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 5000 });
    this.socket.on('room', (v: LobbyView) => { this.lobby = v; this.notify(); });
    this.socket.on('state', (v: PublicState) => { this.state = v; this.notify(); });
    this.socket.on('chat', (m: ChatMessage) => { this.chats.push(m); this.notify(); });
    this.socket.on('typing', (t: any) => { this.typings.push(t); });
    this.socket.on('toast', (t: any) => { this.toasts.push(t); });
    this.socket.on('kicked', (k: any) => { this.kicked = k; this.notify(); });
    this.socket.on('profile', (p: any) => { this.profile = p; });
  }

  private notify() { for (const w of this.waiters.splice(0)) w(); }

  emit(event: string, payload: any = {}): Promise<any> {
    return this.socket.timeout(4000).emitWithAck(event, payload).catch((err: Error) => ({ ok: false, error: 'timeout:' + err.message }));
  }

  async connect() {
    if (this.socket.connected) return;
    await new Promise<void>((resolve, reject) => {
      this.socket.once('connect', () => resolve());
      this.socket.once('connect_error', (e) => reject(e));
    });
  }

  async auth(name?: string, token?: string) {
    await this.connect();
    const res = await this.emit('auth', { token: token ?? (this.token || undefined), name });
    if (!res.ok) throw new Error('auth failed: ' + res.error);
    this.id = res.profile.id;
    this.token = res.token;
    this.profile = res.profile;
    if (res.lobby) this.lobby = res.lobby;
    if (res.match) this.state = res.match;
    if (name) await this.setProfile(name, 0);
    return res;
  }

  async setProfile(name: string, character = 0) {
    const res = await this.emit('profile.set', { name, character });
    if (res.ok) { this.name = name; this.profile = res.profile; }
    return res;
  }

  async waitFor(pred: () => boolean, timeoutMs = 30000, label = 'condition'): Promise<void> {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > timeoutMs) throw new Error(`waitFor timeout: ${label} | lobby=${JSON.stringify(this.lobby?.status)} state=${this.state?.step} round=${this.state?.round.roundNumber}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 50);
        this.waiters.push(() => { clearTimeout(t); resolve(); });
      });
    }
  }

  close() {
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }
}

// Plays a client's seat automatically from its own recipient-specific view, like a human would.
export class AutoPlayer {
  private rng: Rng;
  private acting = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  persona: BotPersona = 'strategic';

  constructor(private client: TestClient, seed = 1) {
    this.rng = new Rng(seed);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, 40);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (this.acting) return;
    const st = this.client.state;
    if (!st || st.step === 'results' || !st.you || !st.you.active || !st.you.inputKind) return;
    if (st.you.submitted) return;
    if (st.deadline - st.serverNow > 3000) {
      // still fine to answer immediately (fast tests)
    }
    this.acting = true;
    try {
      if (st.inputKind === 'final') {
        // exercise both final choices
        const action = this.rng.chance(0.5) ? 'steal' : 'split';
        await this.client.emit('match.action', { action });
      } else {
        const action = chooseBotAction(st, st.you.id, this.persona, this.rng);
        if (action !== null) await this.client.emit('match.action', { action });
      }
    } finally {
      this.acting = false;
    }
  }
}
