import crypto from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { MatchEngine } from '../engine/match';
import { Rng } from '../engine/rng';
import {
  ACHIEVEMENTS, BOT_PERSONAS, DURATIONS_FAST, DURATIONS_NORMAL, QUICK_MESSAGES,
} from '../engine/types';
import type { ActionValue, BotPersona, Durations, PlayerSeed, PublicState } from '../engine/types';
import { chooseBotAction, pickBotMessage } from '../bots/bot';
import { getCharacter } from '../engine/characters';
import type {
  Ack, AuthResult, ChatChannel, ChatMessage, LobbyView, OnlineStats,
} from '../shared/protocol';
import type { DataStore } from './store';

export interface ServerConfig {
  port: number;
  host: string;
  publicUrl: string;
  allowedOrigins: string;
  databasePath: string;
  databaseUrl: string;
  databaseSsl: string;
  databaseSslCa: string;
  analyticsEnabled: boolean;
  quickFillWaitMs: number;
  disconnectGraceMs: number;
  roomTtlMs: number;
  lobbyDisconnectGraceMs: number;
  roomMax: number;
  fastMatches: boolean;
  deployToken: string;
}

export interface DrainStatus {
  draining: boolean;
  activeMatches: number;
  activeRooms: number;
  lobbies: number;
  connectedHumans: number;
  onlineSockets: number;
  time: number;
}

export function loadConfig(): ServerConfig {
  const env = process.env;
  // Some cloud platforms set PORT; GAME_PORT is the local default.
  const port = Number(env.PORT || env.GAME_PORT || 8787);
  return {
    port,
    host: env.GAME_HOST || '127.0.0.1',
    // Public URL of the game website (Cloudflare Pages). Used for invite links.
    publicUrl: env.PUBLIC_URL || (env.NODE_ENV === 'production'
      ? `http://127.0.0.1:${port}`
      : 'http://127.0.0.1:5173'),
    allowedOrigins: env.ALLOWED_ORIGINS || '*',
    // DATABASE_URL (Supabase PostgreSQL) wins over the local SQLite file.
    databasePath: env.DATABASE_PATH || './data/trust-nobody.db',
    databaseUrl: env.DATABASE_URL || '',
    databaseSsl: env.DATABASE_SSL || 'auto',
    databaseSslCa: env.DATABASE_SSL_CA || '',
    analyticsEnabled: env.ANALYTICS_ENABLED !== 'false',
    quickFillWaitMs: Number(env.QUICK_FILL_WAIT_MS || 6000),
    disconnectGraceMs: Number(env.DISCONNECT_GRACE_MS || 15000),
    roomTtlMs: Number(env.ROOM_TTL_MS || 600000),
    lobbyDisconnectGraceMs: Number(env.LOBBY_GRACE_MS || 20000),
    roomMax: Number(env.ROOM_MAX || 400),
    fastMatches: env.FAST_MATCHES === 'true',
    // Shared secret for local loopback-only deployment control endpoints.
    deployToken: env.DEPLOY_TOKEN || '',
  };
}

interface RoomMember {
  id: string;
  name: string;
  character: number;
  connected: boolean;
  socketId: string | null;
  joinedAt: number;
  disconnectedAt: number | null;
}

interface RoomSpectator {
  id: string;
  name: string;
  socketId: string | null;
  connected: boolean;
  joinedAt: number;
  disconnectedAt: number | null;
}

interface ChatLogEntry {
  msg: ChatMessage;
  to: 'public' | 'spectator' | string[];
}

interface Room {
  id: string;
  code: string | null;
  type: 'quick' | 'private' | 'practice';
  status: 'lobby' | 'playing' | 'finished';
  hostId: string | null;
  settings: { bots: boolean; durations: 'normal' | 'fast' };
  members: Map<string, RoomMember>;
  spectators: Map<string, RoomSpectator>;
  engine: MatchEngine | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  finalizedAt: number | null;
  firstHumanAt: number | null;
  quickWaitMs: number;
  chatLog: ChatLogEntry[];
  lastActivity: number;
  botPlans: Map<string, { dueAt: number; kind: 'action' | 'chat' }>;
  lastBotMessage: Map<string, string>;
  lastBotChatAt: number;
  botPhaseKey: string;
  botChatSent: number;
  botChatScheduled: number;
  botRng: Rng;
  botRngCounter: number;
  resultPersisted: boolean;
  kickedIds: Set<string>;
  lastStateVersion: number;
  lastBroadcastAt: number;
  lastLobbyHash: string;
}

const BOT_NAMES = ['Vex', 'Nova', 'Rook', 'Zara', 'Milo', 'Kira', 'Otis', 'Luna', 'Dex', 'Iris', 'Juno', 'Ezra', 'Sable', 'Flint', 'Nyx', 'Orin'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const zAuth = z.object({ token: z.string().max(128).optional(), name: z.string().max(60).optional() }).passthrough();
const zProfile = z.object({ name: z.string().min(1).max(40), character: z.number().int().min(0).max(15) });
const zChat = z.object({ channel: z.enum(['public', 'pair', 'spectator']), text: z.string().min(1).max(240) });
const zSettings = z.object({ bots: z.boolean().optional(), durations: z.enum(['normal', 'fast']).optional() });
const zCreate = z.object({ bots: z.boolean().optional(), durations: z.enum(['normal', 'fast']).optional() });
const zJoin = z.object({ code: z.string().min(4).max(10), asSpectator: z.boolean().optional() });
const zAction = z.object({ action: z.unknown() });
const zReport = z.object({ targetName: z.string().min(1).max(40), reason: z.string().min(1).max(300) });
const zAnalytics = z.object({ name: z.string().min(1).max(50), meta: z.record(z.string(), z.unknown()).optional() });

export function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const ANALYTICS_ALLOW = new Set([
  'page_view', 'play_click', 'matchmaking_start', 'matchmaking_cancel', 'match_start',
  'round_complete', 'round_abandon', 'rematch_request', 'invite_copy', 'result_download',
  'share_click', 'return_visit', 'session_end', 'lobby_create', 'lobby_join',
]);

export class RoomManager {
  readonly rooms = new Map<string, Room>();
  readonly playerRoom = new Map<string, string>();
  private readonly characterByGuest = new Map<string, number>();
  private readonly loginAttempts = new Map<string, { count: number; resetAt: number }>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private draining = false;

  constructor(private readonly io: Server, private readonly store: DataStore, readonly config: ServerConfig) {}

  startTicker() {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      try { this.tick(); } catch (err) { console.error('[tick]', (err as Error).message); }
    }, 100);
  }

  stop() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  // ---------- deployment drain ----------
  isDraining(): boolean { return this.draining; }

  beginDrain(): DrainStatus {
    this.draining = true;
    return this.drainStatus();
  }

  cancelDrain(): DrainStatus {
    this.draining = false;
    return this.drainStatus();
  }

  drainStatus(): DrainStatus {
    let activeMatches = 0, activeRooms = 0, lobbies = 0, onlineSockets = 0, connectedHumans = 0;
    for (const room of this.rooms.values()) {
      if (room.status === 'playing' && room.engine) activeMatches++;
      if (room.status !== 'finished') activeRooms++;
      if (room.status === 'lobby') lobbies++;
    }
    for (const sock of this.io.sockets.sockets.values()) {
      onlineSockets++;
      if ((sock as any).data?.guestId) connectedHumans++;
    }
    return {
      draining: this.draining, activeMatches, activeRooms, lobbies,
      connectedHumans, onlineSockets, time: Date.now(),
    };
  }

  // ---------- socket setup ----------
  attach() {
    this.io.on('connection', (socket) => this.onConnection(socket));
  }

  private onConnection(socket: Socket) {
    socket.on('auth', (payload, ack) => this.handle(socket, ack, () => this.handleAuth(socket, payload)));
    socket.on('profile.set', (payload, ack) => this.handle(socket, ack, () => this.handleProfileSet(socket, payload)));
    socket.on('quick.play', (_p, ack) => this.handle(socket, ack, () => this.handleQuickPlay(socket)));
    socket.on('quick.cancel', (_p, ack) => this.handle(socket, ack, () => this.handleQuickCancel(socket)));
    socket.on('practice.start', (_p, ack) => this.handle(socket, ack, () => this.handlePractice(socket)));
    socket.on('room.create', (payload, ack) => this.handle(socket, ack, () => this.handleRoomCreate(socket, payload)));
    socket.on('room.join', (payload, ack) => this.handle(socket, ack, () => this.handleRoomJoin(socket, payload)));
    socket.on('room.leave', (_p, ack) => this.handle(socket, ack, () => this.handleRoomLeave(socket)));
    socket.on('room.setSettings', (payload, ack) => this.handle(socket, ack, () => this.handleSetSettings(socket, payload)));
    socket.on('room.kick', (payload, ack) => this.handle(socket, ack, () => this.handleKick(socket, payload)));
    socket.on('room.start', (_p, ack) => this.handle(socket, ack, () => this.handleStart(socket)));
    socket.on('room.rematch', (_p, ack) => this.handle(socket, ack, () => this.handleRematch(socket)));
    socket.on('room.state', (_p, ack) => this.handle(socket, ack, () => this.handleRoomState(socket)));
    socket.on('match.action', (payload, ack) => this.handle(socket, ack, () => this.handleAction(socket, payload)));
    socket.on('chat.send', (payload, ack) => this.handle(socket, ack, () => this.handleChat(socket, payload)));
    socket.on('chat.typing', (payload, ack) => this.handle(socket, ack, () => this.handleTyping(socket, payload)));
    socket.on('player.report', (payload, ack) => this.handle(socket, ack, () => this.handleReport(socket, payload)));
    socket.on('analytics.event', (payload, ack) => this.handle(socket, ack, () => this.handleAnalytics(socket, payload)));
    socket.on('disconnect', () => this.onDisconnect(socket));
  }

  private handle(socket: Socket, ack: unknown, fn: () => Ack | void | Promise<Ack | void>) {
    const reply = typeof ack === 'function' ? (ack as (r: Ack) => void) : () => {};
    const fail = (err: unknown) => {
      console.error('[socket]', (err as Error).message);
      reply({ ok: false, error: 'server_error' });
    };
    try {
      if (!this.config.allowedOrigins || this.config.allowedOrigins === '*') { /* origin check disabled in open dev mode */ } else {
        const origin = (socket.handshake.headers.origin || '').replace(/\/$/, '');
        const allowed = this.config.allowedOrigins.split(',').map((s) => s.trim().replace(/\/$/, ''));
        if (origin && !allowed.includes(origin)) { reply({ ok: false, error: 'origin_not_allowed' }); return; }
      }
      const res = fn();
      const thenable = !!res && typeof (res as { then?: unknown }).then === 'function';
      if (thenable) {
        void (res as Promise<Ack | void>).then((value) => reply(value ?? { ok: true }), fail);
      } else {
        reply((res as Ack | void) ?? { ok: true });
      }
    } catch (err) {
      fail(err);
    }
  }

  private async guest(socket: Socket) {
    const id = (socket.data as { guestId?: string }).guestId;
    if (!id) return null;
    return await this.store.guestById(id);
  }

  // Fire-and-forget analytics write. A database hiccup must never stop a match.
  private track(name: string, guestId: string | null, meta: Record<string, unknown> | null, matchId: string | null = null) {
    try {
      void Promise.resolve(this.store.recordAnalytics(name, guestId, meta, matchId))
        .catch((err) => console.error('[db] analytics failed:', (err as Error).message));
    } catch (err) {
      console.error('[db] analytics failed:', (err as Error).message);
    }
  }

  // ---------- auth & profile ----------
  private async handleAuth(socket: Socket, payload: unknown): Promise<Ack> {
    const parsed = zAuth.safeParse(payload ?? {});
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    const token = typeof parsed.data.token === 'string' ? parsed.data.token : '';
    let guest = token ? await this.store.guestByToken(token) : null;
    if (!guest) {
      const name = sanitizeText(parsed.data.name ?? '', 16);
      guest = await this.store.createGuest(name);
    } else {
      await this.store.touchGuest(guest.id);
      const provided = sanitizeText(parsed.data.name ?? '', 16);
      if (provided && provided !== guest.name) { await this.store.setGuestName(guest.id, provided); guest = (await this.store.guestById(guest.id))!; }
    }
    (socket as any).data.guestId = guest.id;
    (socket as any).data.token = guest.token;
    (socket as any).data.chatTimes = [];
    if (!this.characterByGuest.has(guest.id)) this.characterByGuest.set(guest.id, Math.floor(Math.random() * 16));

    let roomId: string | null = this.playerRoom.get(guest.id) ?? null;
    let lobby: LobbyView | null = null;
    let match: PublicState | null = null;
    if (roomId) {
      const room = this.rooms.get(roomId);
      if (!room) { roomId = null; this.playerRoom.delete(guest.id); }
      else {
        const rebound = this.rebind(socket, guest.id, room);
        if (rebound) {
          lobby = this.lobbyViewFor(room, guest.id);
          match = this.stateFor(room, guest.id);
          this.sendChatReplay(socket, room, guest.id);
        } else { roomId = null; this.playerRoom.delete(guest.id); }
      }
    }
    const profile = (await this.store.getProfile(guest.id))!;
    const result: AuthResult = { ok: true, token: guest.token, profile, roomId, lobby, match };
    // AuthResult has no index signature; Ack is compatible through spread.
    return { ...result };
  }

  private rebind(socket: Socket, guestId: string, room: Room): boolean {
    const m = room.members.get(guestId);
    if (m) {
      m.connected = true; m.socketId = socket.id; m.disconnectedAt = null;
      if (room.engine) room.engine.setConnected(guestId, true);
      socket.join(this.chan(room));
      this.broadcastLobby(room);
      this.broadcastState(room, true);
      return true;
    }
    const s = room.spectators.get(guestId);
    if (s) {
      s.connected = true; s.socketId = socket.id; s.disconnectedAt = null;
      socket.join(this.chan(room));
      this.broadcastLobby(room);
      this.broadcastState(room, true);
      return true;
    }
    return false;
  }

  private async handleProfileSet(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const parsed = zProfile.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    const name = sanitizeText(parsed.data.name, 16);
    if (name.length < 1) return { ok: false, error: 'bad_name' };
    await this.store.setGuestName(guest.id, name);
    this.characterByGuest.set(guest.id, parsed.data.character);
    const roomId = this.playerRoom.get(guest.id);
    if (roomId) {
      const room = this.rooms.get(roomId);
      const m = room?.members.get(guest.id);
      if (room && m && room.status === 'lobby') {
        m.name = name; m.character = parsed.data.character;
        this.broadcastLobby(room);
      }
    }
    return { ok: true, profile: await this.store.getProfile(guest.id) };
  }

  // ---------- helpers ----------
  private chan(room: Room): string { return `room:${room.id}`; }

  private newId(prefix: string): string { return `${prefix}_${crypto.randomBytes(6).toString('hex')}`; }

  private newRoomCode(): string {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      const bytes = crypto.randomBytes(6);
      for (let i = 0; i < 6; i++) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      if (![...this.rooms.values()].some((r) => r.code === code)) return code;
    }
    return 'TN' + crypto.randomBytes(3).toString('hex').toUpperCase();
  }

  private makeRoom(type: Room['type'], code: string | null, hostId: string | null, settings: { bots: boolean; durations: 'normal' | 'fast' }): Room {
    const room: Room = {
      id: this.newId('r'), code, type, status: 'lobby', hostId,
      settings: { bots: settings.bots, durations: settings.durations },
      members: new Map(), spectators: new Map(), engine: null,
      createdAt: Date.now(), startedAt: null, endedAt: null, finalizedAt: null,
      firstHumanAt: null, quickWaitMs: this.config.quickFillWaitMs,
      chatLog: [], lastActivity: Date.now(),
      botPlans: new Map(), lastBotMessage: new Map(), lastBotChatAt: 0, botPhaseKey: '',
      botChatSent: 0, botChatScheduled: 0, botRng: new Rng(Date.now() >>> 0), botRngCounter: 0,
      resultPersisted: false, kickedIds: new Set(), lastStateVersion: -1, lastBroadcastAt: 0, lastLobbyHash: '',
    };
    this.rooms.set(room.id, room);
    return room;
  }

  private botRngFor(room: Room): Rng {
    room.botRngCounter++;
    return new Rng((room.engine?.seed ?? 1) ^ Math.imul(room.botRngCounter + 1, 2654435761) ^ (Date.now() & 0xffff));
  }

  private displayName(guest: { id: string; name: string }): string {
    return guest.name && guest.name.length > 0 ? guest.name : `Player ${guest.id.slice(-4)}`;
  }

  private addMember(room: Room, socket: Socket, guest: { id: string; name: string }): RoomMember {
    const m: RoomMember = {
      id: guest.id,
      name: this.displayName(guest),
      character: this.characterByGuest.get(guest.id) ?? Math.floor(Math.random() * 16),
      connected: true, socketId: socket.id, joinedAt: Date.now(), disconnectedAt: null,
    };
    room.members.set(guest.id, m);
    this.playerRoom.set(guest.id, room.id);
    socket.join(this.chan(room));
    return m;
  }

  private leaveOtherRooms(socket: Socket, guestId: string, exceptRoomId?: string) {
    const oldId = this.playerRoom.get(guestId);
    if (!oldId || oldId === exceptRoomId) return;
    const old = this.rooms.get(oldId);
    if (!old) { this.playerRoom.delete(guestId); return; }
    if (old.status === 'lobby') this.removeFromLobby(old, guestId, socket);
    else if (old.status === 'finished') this.removeFinishedMember(old, guestId, socket);
    else {
      // playing: mark disconnected, keep record for caretaker until match ends
      const m = old.members.get(guestId);
      if (m && m.socketId === socket.id) {
        m.connected = false; m.socketId = null; m.disconnectedAt = Date.now();
        old.engine?.setConnected(guestId, false);
        socket.leave(this.chan(old));
        this.broadcastState(old, true);
        this.broadcastLobby(old);
      }
      this.playerRoom.delete(guestId);
    }
  }

  private removeFromLobby(room: Room, guestId: string, socket?: Socket) {
    if (!room.members.has(guestId)) return;
    room.members.delete(guestId);
    this.playerRoom.delete(guestId);
    if (socket) socket.leave(this.chan(room));
    const s = room.spectators.get(guestId);
    if (s) { room.spectators.delete(guestId); }
    if (room.hostId === guestId) this.transferHost(room);
    if (room.members.size === 0) {
      this.rooms.delete(room.id);
    } else {
      this.broadcastLobby(room);
    }
  }

  private removeFinishedMember(room: Room, guestId: string, socket?: Socket) {
    room.members.delete(guestId);
    room.spectators.delete(guestId);
    this.playerRoom.delete(guestId);
    if (socket) socket.leave(this.chan(room));
    if (room.status === 'finished' && room.members.size === 0) this.rooms.delete(room.id);
    else this.broadcastLobby(room);
  }

  private transferHost(room: Room) {
    const next = [...room.members.values()].find((m) => m.connected) ?? [...room.members.values()][0];
    room.hostId = next ? next.id : null;
  }

  // ---------- lobby views & broadcasts ----------
  private lobbyViewFor(room: Room, viewerId: string | null, spectator = false): LobbyView {
    const members = [...room.members.values()].map((m) => ({
      id: m.id, name: m.name, character: m.character, connected: m.connected,
      isHost: room.hostId === m.id, isYou: m.id === viewerId,
    }));
    const spectators = [...room.spectators.values()].map((s) => ({ id: s.id, name: s.name }));
    const isMember = viewerId ? room.members.has(viewerId) : false;
    return {
      roomId: room.id, code: room.code, type: room.type, status: room.status, hostId: room.hostId,
      settings: { ...room.settings }, members, spectators,
      you: viewerId ? {
        id: viewerId, isHost: room.hostId === viewerId,
        isSpectator: spectator || (!isMember && (room.spectators.has(viewerId) || true)),
      } : null,
      fillWaitMs: room.quickWaitMs,
      searchStartedAt: room.firstHumanAt,
      matchMode: room.engine?.mode ?? null,
      inviteUrl: room.type === 'private' && room.code ? `${this.config.publicUrl.replace(/\/$/, '')}/r/${room.code}` : null,
    };
  }

  private broadcastLobby(room: Room) {
    for (const m of room.members.values()) {
      if (!m.connected || !m.socketId) continue;
      const sock = this.io.sockets.sockets.get(m.socketId);
      if (sock) sock.emit('room', this.lobbyViewFor(room, m.id, false));
    }
    for (const s of room.spectators.values()) {
      if (!s.connected || !s.socketId) continue;
      const sock = this.io.sockets.sockets.get(s.socketId);
      if (sock) sock.emit('room', this.lobbyViewFor(room, s.id, true));
    }
  }

  private stateFor(room: Room, viewerId: string | null, spectator = false): PublicState | null {
    if (!room.engine) return null;
    if (viewerId === null || spectator) return room.engine.viewFor(spectator ? null : viewerId, spectator ? { spectator: true } : undefined);
    if (room.spectators.has(viewerId)) return room.engine.viewFor(null, { spectator: true });
    return room.engine.viewFor(viewerId);
  }

  private broadcastState(room: Room, force = false) {
    const eng = room.engine;
    if (!eng) return;
    const now = Date.now();
    if (!force && now - room.lastBroadcastAt < 120) return;
    for (const m of room.members.values()) {
      if (!m.connected || !m.socketId) continue;
      const sock = this.io.sockets.sockets.get(m.socketId);
      if (sock) sock.emit('state', eng.viewFor(m.id));
    }
    for (const s of room.spectators.values()) {
      if (!s.connected || !s.socketId) continue;
      const sock = this.io.sockets.sockets.get(s.socketId);
      if (sock) sock.emit('state', eng.viewFor(null, { spectator: true }));
    }
    room.lastStateVersion = eng.version;
    room.lastBroadcastAt = now;
  }

  // ---------- quick play / rooms ----------
  private async handleQuickPlay(socket: Socket): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    if (this.draining) return { ok: false, error: 'server_draining' };
    const now = Date.now();
    this.leaveOtherRooms(socket, guest.id);
    let room: Room | undefined;
    for (const r of this.rooms.values()) {
      if (r.type === 'quick' && r.status === 'lobby' && r.members.size > 0 && r.members.size < 10 && !r.members.has(guest.id)) {
        room = r; break;
      }
    }
    if (!room) {
      if (this.rooms.size >= this.config.roomMax) return { ok: false, error: 'server_busy' };
      room = this.makeRoom('quick', null, guest.id, { bots: true, durations: 'normal' });
    }
    if (!this.addMember(room, socket, guest)) return { ok: false, error: 'join_failed' };
    if (!room.hostId) room.hostId = guest.id;
    if (!room.firstHumanAt) room.firstHumanAt = now;
    this.track('matchmaking_start', guest.id, null);
    this.broadcastLobby(room);
    return { ok: true, roomId: room.id, code: room.code };
  }

  private async handleQuickCancel(socket: Socket): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const roomId = this.playerRoom.get(guest.id);
    if (roomId) {
      const room = this.rooms.get(roomId);
      if (room && room.type === 'quick' && room.status === 'lobby') {
        this.removeFromLobby(room, guest.id, socket);
        this.track('matchmaking_cancel', guest.id, null);
      }
    }
    return { ok: true };
  }

  private async handlePractice(socket: Socket): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    if (this.draining) return { ok: false, error: 'server_draining' };
    if (this.rooms.size >= this.config.roomMax) return { ok: false, error: 'server_busy' };
    this.leaveOtherRooms(socket, guest.id);
    const room = this.makeRoom('practice', null, guest.id, { bots: true, durations: 'normal' });
    this.addMember(room, socket, guest);
    const started = this.startMatch(room);
    if (!started.ok) return started;
    this.track('match_start', guest.id, { mode: 'practice' });
    return { ok: true, roomId: room.id };
  }

  private async handleRoomCreate(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    if (this.draining) return { ok: false, error: 'server_draining' };
    const parsed = zCreate.safeParse(payload ?? {});
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    if (this.rooms.size >= this.config.roomMax) return { ok: false, error: 'server_busy' };
    this.leaveOtherRooms(socket, guest.id);
    const code = this.newRoomCode();
    const room = this.makeRoom('private', code, guest.id, {
      bots: parsed.data.bots !== false,
      durations: parsed.data.durations === 'fast' ? 'fast' : 'normal',
    });
    this.addMember(room, socket, guest);
    this.track('lobby_create', guest.id, null);
    this.broadcastLobby(room);
    return { ok: true, roomId: room.id, code, inviteUrl: this.lobbyViewFor(room, guest.id).inviteUrl };
  }

  private async handleRoomJoin(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const parsed = zJoin.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    const code = parsed.data.code.trim().toUpperCase();
    const room = [...this.rooms.values()].find((r) => r.code === code);
    if (!room) return { ok: false, error: 'room_not_found' };
    return this.joinRoom(socket, guest, room, !!parsed.data.asSpectator);
  }

  private joinRoom(socket: Socket, guest: { id: string; name: string }, room: Room, joinAsSpectator: boolean): Ack {
    const existing = room.members.get(guest.id);
    if (existing) {
      this.rebind(socket, guest.id, room);
      return { ok: true, roomId: room.id, code: room.code };
    }
    if (this.draining) return { ok: false, error: 'server_draining' };
    this.leaveOtherRooms(socket, guest.id, room.id);
    if (room.status === 'lobby' && !joinAsSpectator) {
      if (room.members.size >= 10) return { ok: false, error: 'room_full' };
      if (room.kickedIds.has(guest.id)) return { ok: false, error: 'kicked' };
      this.addMember(room, socket, guest);
      if (!room.hostId) room.hostId = guest.id;
      if (room.type === 'quick' && !room.firstHumanAt) room.firstHumanAt = Date.now();
      this.track('lobby_join', guest.id, null);
      this.track('invite_join', guest.id, { roomType: room.type });
      this.broadcastLobby(room);
      return { ok: true, roomId: room.id, code: room.code };
    }
    // spectator (ongoing or finished match)
    const s: RoomSpectator = {
      id: guest.id, name: this.displayName(guest), socketId: socket.id, connected: true,
      joinedAt: Date.now(), disconnectedAt: null,
    };
    room.spectators.set(guest.id, s);
    this.playerRoom.set(guest.id, room.id);
    socket.join(this.chan(room));
    const lobby = this.lobbyViewFor(room, guest.id, true);
    socket.emit('room', lobby);
    const state = this.stateFor(room, guest.id, true);
    if (state) socket.emit('state', state);
    this.sendChatReplay(socket, room, guest.id);
    this.broadcastLobby(room);
    return { ok: true, roomId: room.id, code: room.code, spectator: true };
  }

  private async handleRoomLeave(socket: Socket): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const roomId = this.playerRoom.get(guest.id);
    if (!roomId) return { ok: true };
    const room = this.rooms.get(roomId);
    if (!room) { this.playerRoom.delete(guest.id); return { ok: true }; }
    if (room.status === 'playing') {
      // voluntary leave: treat like disconnect, caretaker bot takes over, free the player for other rooms
      const m = room.members.get(guest.id);
      if (m) {
        m.connected = false; m.socketId = null; m.disconnectedAt = Date.now() - 1000;
        room.engine?.setConnected(guest.id, false);
      }
      const s = room.spectators.get(guest.id);
      if (s) { room.spectators.delete(guest.id); }
      socket.leave(this.chan(room));
      this.playerRoom.delete(guest.id);
      this.broadcastState(room, true);
      this.broadcastLobby(room);
      return { ok: true };
    }
    if (room.status === 'finished') this.removeFinishedMember(room, guest.id, socket);
    else this.removeFromLobby(room, guest.id, socket);
    return { ok: true };
  }

  private async handleSetSettings(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const parsed = zSettings.safeParse(payload ?? {});
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return { ok: false, error: 'not_in_room' };
    if (room.status !== 'lobby') return { ok: false, error: 'match_running' };
    if (room.hostId !== guest.id) return { ok: false, error: 'host_only' };
    if (parsed.data.bots !== undefined) room.settings.bots = parsed.data.bots;
    if (parsed.data.durations !== undefined) room.settings.durations = parsed.data.durations;
    this.broadcastLobby(room);
    return { ok: true };
  }

  private async handleKick(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const targetId = (payload as { playerId?: unknown })?.playerId;
    if (typeof targetId !== 'string') return { ok: false, error: 'bad_request' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return { ok: false, error: 'not_in_room' };
    if (room.status !== 'lobby') return { ok: false, error: 'match_running' };
    if (room.hostId !== guest.id) return { ok: false, error: 'host_only' };
    if (targetId === guest.id) return { ok: false, error: 'cannot_kick_self' };
    if (!room.members.has(targetId)) return { ok: false, error: 'not_member' };
    const target = room.members.get(targetId)!;
    room.kickedIds.add(targetId);
    room.members.delete(targetId);
    this.playerRoom.delete(targetId);
    if (target.socketId) {
      const sock = this.io.sockets.sockets.get(target.socketId);
      if (sock) {
        sock.emit('kicked', { reason: 'Removed by the host.' });
        sock.leave(this.chan(room));
      }
    }
    this.broadcastLobby(room);
    return { ok: true };
  }

  private async handleStart(socket: Socket): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return { ok: false, error: 'not_in_room' };
    if (room.status !== 'lobby') return { ok: false, error: 'match_running' };
    if (room.hostId !== guest.id) return { ok: false, error: 'host_only' };
    if (room.type === 'quick') return { ok: false, error: 'auto_start' };
    return this.startMatch(room, true);
  }

  private startMatch(room: Room, checkRequirements = false): Ack {
    if (this.draining) return { ok: false, error: 'server_draining' };
    if (room.status === 'playing') return { ok: false, error: 'already_started' };
    const connected = [...room.members.values()].filter((m) => m.connected);
    for (const m of room.members.values()) {
      if (!m.connected) { this.playerRoom.delete(m.id); room.members.delete(m.id); }
    }
    const humans = connected;
    if (humans.length === 0) return { ok: false, error: 'no_players' };
    if (checkRequirements && room.type === 'private' && !room.settings.bots && humans.length !== 10) {
      return { ok: false, error: 'need_ten_humans' };
    }
    const now = Date.now();
    const usedChars = new Set(humans.map((h) => h.character));
    const freeChars: number[] = [];
    for (let i = 0; i < 16; i++) if (!usedChars.has(i)) freeChars.push(i);
    const shuffledChars = crypto.randomBytes(freeChars.length || 1);
    void shuffledChars;
    const players: PlayerSeed[] = humans.map((h) => ({
      id: h.id, name: h.name, character: h.character, isBot: false,
    }));
    const personas = [...BOT_PERSONAS];
    // Unique bot names within the match, never matching a human player's name.
    const usedNames = new Set(humans.map((h) => h.name.trim().toLowerCase()));
    const botPool = BOT_NAMES.filter((n) => !usedNames.has(n.toLowerCase()));
    for (let i = botPool.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [botPool[i], botPool[j]] = [botPool[j], botPool[i]];
    }
    let charIdx = 0;
    for (let i = 0; i < 10 - humans.length; i++) {
      const botId = this.newId('bot');
      const botName = botPool.length > 0
        ? botPool[i % botPool.length] + (i >= botPool.length ? ` ${Math.floor(i / botPool.length) + 1}` : '')
        : `CPU ${i + 1}`;
      const character = freeChars.length > 0 ? freeChars[charIdx % freeChars.length] : (humans.length + i) % 16;
      charIdx++;
      players.push({
        id: botId, name: botName, character, isBot: true,
        botPersona: personas[(i + humans.length) % personas.length],
      });
    }
    const seed = crypto.randomInt(1, 2 ** 31 - 1);
    const durations: Durations = (this.config.fastMatches || room.settings.durations === 'fast') ? DURATIONS_FAST : DURATIONS_NORMAL;
    const matchId = this.newId('m');
    const practice = room.type === 'practice';
    const ranked = room.type === 'quick' && humans.length >= 5 && !practice;
    const mode = practice ? 'practice' : room.type === 'private' ? 'private' : 'quick';
    let engine: MatchEngine;
    try {
      engine = new MatchEngine({ id: matchId, mode, practice, ranked, seed, players, durations, now });
    } catch (err) {
      return { ok: false, error: 'match_create_failed' };
    }
    for (const h of humans) engine.setConnected(h.id, h.connected);
    room.engine = engine;
    room.status = 'playing';
    room.startedAt = now;
    room.endedAt = null;
    room.finalizedAt = null;
    room.resultPersisted = false;
    room.chatLog = [];
    room.botPlans.clear();
    room.lastBotMessage.clear();
    room.botRng = new Rng(seed ^ 0x5bd1e995);
    room.botChatSent = 0; room.botChatScheduled = 0; room.botPhaseKey = '';
    room.lastStateVersion = -1;
    if (!room.hostId) room.hostId = humans[0].id;
    this.track('match_start', null, {
      mode, humans: humans.length, bots: 10 - humans.length, ranked,
    }, matchId);
    this.broadcastLobby(room);
    this.broadcastState(room, true);
    return { ok: true, roomId: room.id, matchId };
  }

  private async handleRematch(socket: Socket): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    if (this.draining) return { ok: false, error: 'server_draining' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return { ok: false, error: 'not_in_room' };
    if (room.status !== 'finished') return { ok: false, error: 'match_not_finished' };
    if (room.type === 'practice') return { ok: false, error: 'not_rematchable' };
    if (!room.members.has(guest.id)) return { ok: false, error: 'not_member' };
    // keep connected human members, drop everyone else
    for (const m of [...room.members.values()]) {
      if (!m.connected) {
        this.playerRoom.delete(m.id);
        room.members.delete(m.id);
      }
    }
    if (room.members.size === 0) { this.rooms.delete(room.id); return { ok: false, error: 'not_in_room' }; }
    if (room.type === 'quick') {
      room.type = 'private';
      room.code = this.newRoomCode();
      room.settings.bots = true;
    }
    room.engine = null;
    room.status = 'lobby';
    room.spectators.clear();
    room.chatLog = [];
    room.botPlans.clear();
    room.lastBotMessage.clear();
    room.resultPersisted = false;
    room.finalizedAt = null;
    room.startedAt = null;
    room.endedAt = null;
    room.firstHumanAt = null;
    room.kickedIds.clear();
    if (!room.hostId || !room.members.has(room.hostId) || !room.members.get(room.hostId)!.connected) room.hostId = guest.id;
    this.track('rematch_request', guest.id, null);
    this.broadcastLobby(room);
    return { ok: true, roomId: room.id, code: room.code };
  }

  private async handleRoomState(socket: Socket): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return { ok: true, lobby: null, match: null, roomId: null };
    const isSpectator = room.spectators.has(guest.id) || !room.members.has(guest.id);
    return {
      ok: true,
      roomId: room.id,
      lobby: this.lobbyViewFor(room, guest.id, isSpectator),
      match: this.stateFor(room, guest.id, isSpectator),
    };
  }

  // ---------- actions ----------
  private async handleAction(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const parsed = zAction.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room || !room.engine || room.status !== 'playing') return { ok: false, error: 'no_match' };
    if (!room.members.has(guest.id)) return { ok: false, error: 'not_in_match' };
    const engine = room.engine;
    const res = engine.submit(guest.id, parsed.data.action as ActionValue, Date.now());
    if (res.ok) {
      this.broadcastState(room, true);
      return { ok: true, duplicate: res.duplicate ?? false };
    }
    return { ok: false, error: res.error };
  }

  // ---------- chat ----------
  private pushChat(room: Room, msg: ChatMessage, to: ChatLogEntry['to']) {
    room.chatLog.push({ msg, to });
    if (room.chatLog.length > 120) room.chatLog.splice(0, room.chatLog.length - 120);
  }

  private activeHumanIds(room: Room): string[] {
    const eng = room.engine;
    if (!eng) return [];
    return eng.active().filter((p) => !p.isBot && room.members.has(p.id)).map((p) => p.id);
  }

  private spectatorIds(room: Room): string[] {
    const out = new Set<string>();
    for (const s of room.spectators.keys()) out.add(s);
    if (room.engine) {
      for (const p of room.engine.players) {
        if (p.eliminated && !p.isBot && room.members.has(p.id)) out.add(p.id);
      }
    }
    return [...out];
  }

  private emitToIds(room: Room, msg: ChatMessage, ids: string[], isSpectatorMsg = false) {
    for (const id of ids) {
      let socketId: string | null = null;
      if (isSpectatorMsg) {
        const s = room.spectators.get(id);
        const m = room.members.get(id);
        socketId = s?.socketId ?? m?.socketId ?? null;
      } else {
        socketId = room.members.get(id)?.socketId ?? room.spectators.get(id)?.socketId ?? null;
      }
      if (!socketId) continue;
      const sock = this.io.sockets.sockets.get(socketId);
      if (sock) sock.emit('chat', msg);
    }
  }

  private emitChat(room: Room, msg: ChatMessage, to: ChatLogEntry['to']) {
    if (Array.isArray(to)) {
      this.emitToIds(room, msg, to, false);
      return;
    }
    if (to === 'spectator') {
      this.emitToIds(room, msg, this.spectatorIds(room), true);
      return;
    }
    // public
    if (room.status === 'lobby') {
      this.emitToIds(room, msg, [...room.members.keys()], false);
      return;
    }
    const ids = this.activeHumanIds(room);
    this.emitToIds(room, msg, ids, false);
  }

  private chatRecipients(room: Room, msg: ChatMessage, to: ChatLogEntry['to'], excludeSocketId?: string) {
    // used for typing indicators
    let ids: string[] = [];
    let spectator = false;
    if (Array.isArray(to)) ids = to;
    else if (to === 'spectator') { ids = this.spectatorIds(room); spectator = true; }
    else ids = room.status === 'lobby' ? [...room.members.keys()] : this.activeHumanIds(room);
    for (const id of ids) {
      const s = spectator ? (room.spectators.get(id)?.socketId ?? room.members.get(id)?.socketId) : (room.members.get(id)?.socketId ?? room.spectators.get(id)?.socketId);
      if (!s || s === excludeSocketId) continue;
      const sock = this.io.sockets.sockets.get(s);
      if (sock) sock.emit('typing', { channel: msg.channel, playerId: msg.playerId, name: msg.name });
    }
  }

  private resolveChannel(room: Room, guestId: string, channel: ChatChannel): { ok: true; to: ChatLogEntry['to'] } | { ok: false; error: string } {
    if (room.status === 'lobby') {
      const m = room.members.get(guestId);
      if (!m) return { ok: false, error: 'not_in_room' };
      if (channel !== 'public') return { ok: false, error: 'channel_unavailable' };
      return { ok: true, to: 'public' };
    }
    if (room.status !== 'playing' || !room.engine) return { ok: false, error: 'chat_closed' };
    const eng = room.engine;
    const p = eng.getPlayer(guestId);
    const active = !!p && !p.eliminated && room.members.has(guestId);
    if (!active) {
      if (channel !== 'spectator') return { ok: false, error: 'spectators_only' };
      return { ok: true, to: 'spectator' };
    }
    if (channel === 'public') return { ok: true, to: 'public' };
    if (channel === 'spectator') return { ok: false, error: 'active_cannot_use_spectator_chat' };
    // pair
    const kind = eng.getRoundKind();
    const step = eng.step;
    const pairRound = (kind === 'betrayal' && step === 'action')
      || (kind === 'finalBetrayal' && (step === 'discussion' || step === 'decision'));
    if (!pairRound) return { ok: false, error: 'pair_chat_unavailable' };
    const partner = eng.partnerOf(guestId);
    if (!partner) return { ok: false, error: 'pair_chat_unavailable' };
    const ids = [guestId, partner].filter((id) => !eng.getPlayer(id)!.isBot);
    return { ok: true, to: ids };
  }

  private async handleChat(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const parsed = zChat.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_message' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return { ok: false, error: 'not_in_room' };

    const text = sanitizeText(parsed.data.text, 140);
    if (!text) return { ok: false, error: 'empty_message' };
    const isQuick = QUICK_MESSAGES.includes(text);

    const resolved = this.resolveChannel(room, guest.id, parsed.data.channel);
    if (!resolved.ok) return { ok: false, error: resolved.error };

    // rate limiting counts only messages that pass channel checks
    const now = Date.now();
    const data = (socket as any).data as { chatTimes?: number[] };
    const times = (data.chatTimes || []).filter((t) => now - t < 12000);
    if (times.length >= 6) return { ok: false, error: 'slow_down' };
    const last = times[times.length - 1] ?? 0;
    if (now - last < (isQuick ? 450 : 800)) return { ok: false, error: 'slow_down' };
    times.push(now);
    data.chatTimes = times;
    const member = room.members.get(guest.id);
    const displayName = member?.name ?? this.displayName(guest);
    const character = member?.character ?? this.characterByGuest.get(guest.id) ?? 0;
    const msg: ChatMessage = {
      id: this.newId('c'), channel: parsed.data.channel, playerId: guest.id, name: displayName,
      character, text, ts: now, isBot: false,
    };
    this.pushChat(room, msg, resolved.to);
    this.emitChat(room, msg, resolved.to);
    room.lastActivity = now;
    return { ok: true };
  }

  private async handleTyping(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const channel = (payload as { channel?: unknown })?.channel;
    if (channel !== 'public' && channel !== 'pair' && channel !== 'spectator') return { ok: false, error: 'bad_request' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return { ok: true };
    const resolved = this.resolveChannel(room, guest.id, channel);
    if (!resolved.ok) return { ok: true };
    const now = Date.now();
    const data = (socket as any).data as { lastTyping?: number };
    if (data.lastTyping && now - data.lastTyping < 900) return { ok: true };
    data.lastTyping = now;
    const member = room.members.get(guest.id);
    const msg = { channel, playerId: guest.id, name: member?.name ?? this.displayName(guest) } as ChatMessage;
    this.chatRecipients(room, msg, resolved.to, socket.id);
    return { ok: true };
  }

  private sendChatReplay(socket: Socket, room: Room, viewerId: string) {
    const eng = room.engine;
    const isSpectator = room.spectators.has(viewerId) || (eng ? !!eng.getPlayer(viewerId)?.eliminated : false);
    const active = eng ? !!eng.getPlayer(viewerId) && !eng.getPlayer(viewerId)!.eliminated : room.members.has(viewerId);
    const visible: ChatMessage[] = [];
    for (const entry of room.chatLog) {
      const { msg, to } = entry;
      if (msg.channel === 'system') { visible.push(msg); continue; }
      if (Array.isArray(to)) {
        if (to.includes(viewerId)) visible.push(msg);
      } else if (to === 'spectator') {
        if (isSpectator) visible.push(msg);
      } else if (to === 'public') {
        if (!isSpectator && (active || room.status === 'lobby')) visible.push(msg);
      }
    }
    for (const msg of visible.slice(-30)) socket.emit('chat', msg);
  }

  private async handleReport(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest) return { ok: false, error: 'not_authenticated' };
    const parsed = zReport.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    const targetName = sanitizeText(parsed.data.targetName, 40);
    const reason = sanitizeText(parsed.data.reason, 300);
    if (!targetName || !reason) return { ok: false, error: 'bad_request' };
    await this.store.saveReport(guest.id, targetName, reason, room?.engine?.id ?? null);
    return { ok: true };
  }

  private async handleAnalytics(socket: Socket, payload: unknown): Promise<Ack> {
    const guest = await this.guest(socket);
    if (!guest || !this.config.analyticsEnabled) return { ok: true };
    const parsed = zAnalytics.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_request' };
    if (!ANALYTICS_ALLOW.has(parsed.data.name)) return { ok: true };
    const now = Date.now();
    const data = (socket as any).data as { lastAnalytics?: number };
    if (data.lastAnalytics && now - data.lastAnalytics < 400) return { ok: true };
    data.lastAnalytics = now;
    const meta = parsed.data.meta ? JSON.parse(JSON.stringify(parsed.data.meta)) : null;
    const roomId = this.playerRoom.get(guest.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    await this.store.recordAnalytics(parsed.data.name, guest.id, meta, room?.engine?.id ?? null);
    return { ok: true };
  }

  // ---------- disconnect ----------
  private onDisconnect(socket: Socket) {
    const guestId = (socket as any).data.guestId as string | undefined;
    if (!guestId) return;
    try {
      void Promise.resolve(this.store.touchGuest(guestId)).catch(() => {});
    } catch { /* a database hiccup must not break the disconnect handler */ }
    const roomId = this.playerRoom.get(guestId);
    if (!roomId) return;
    const room = this.rooms.get(roomId);
    if (!room) { this.playerRoom.delete(guestId); return; }
    const now = Date.now();
    const m = room.members.get(guestId);
    if (m && m.socketId === socket.id) {
      m.connected = false; m.socketId = null; m.disconnectedAt = now;
      if (room.status === 'playing') {
        room.engine?.setConnected(guestId, false);
        this.broadcastState(room, true);
      }
      if (room.status === 'lobby' && room.hostId === guestId) this.transferHost(room);
      this.broadcastLobby(room);
    }
    const s = room.spectators.get(guestId);
    if (s && s.socketId === socket.id) {
      s.connected = false; s.socketId = null; s.disconnectedAt = now;
      this.broadcastLobby(room);
    }
  }

  // ---------- bots & caretaker ----------
  private botDelay(room: Room, persona: BotPersona, remainingMs: number, caretaker: boolean): number {
    const rng = this.botRngFor(room);
    if (caretaker) return Math.min(2600, Math.max(700, remainingMs * 0.25));
    const base: Record<BotPersona, number> = {
      cautious: 0.65, loyal: 0.45, diplomatic: 0.5, strategic: 0.4, manipulative: 0.3,
      aggressive: 0.18, greedy: 0.3, revenge: 0.35, opportunistic: 0.28, random: 0.5,
    };
    const frac = base[persona];
    const raw = Math.min(remainingMs * 0.72, 500 + rng.next() * remainingMs * frac);
    return Math.max(350, Math.floor(raw));
  }

  private runBots(room: Room, now: number) {
    const eng = room.engine;
    if (!eng || eng.step === 'results') return;
    const phaseKey = eng.phaseKey();
    if (room.botPhaseKey !== phaseKey) {
      room.botPhaseKey = phaseKey;
      room.botChatSent = 0;
      room.botChatScheduled = 0;
      // drop stale plans from previous phases
      for (const key of [...room.botPlans.keys()]) {
        if (!key.startsWith(phaseKey + ':')) room.botPlans.delete(key);
      }
    }
    if (now > eng.deadline + 200) return;

    const ik = eng.inputKind();
    if (ik) {
      for (const pid of eng.requiredPlayers()) {
        const p = eng.getPlayer(pid);
        if (!p || p.eliminated) continue;
        const m = room.members.get(pid);
        const caretaker = !p.isBot && !!m && !m.connected && m.disconnectedAt !== null
          && (now - m.disconnectedAt) >= this.config.disconnectGraceMs;
        if (!p.isBot && !caretaker) continue;
        const view = eng.viewFor(pid);
        if (!view.you || view.you.submitted) continue;
        const planKey = `${phaseKey}:${pid}:a`;
        let plan = room.botPlans.get(planKey);
        if (!plan) {
          const remaining = Math.max(150, eng.deadline - now);
          const delay = this.botDelay(room, p.persona ?? 'strategic', remaining, caretaker);
          plan = { dueAt: now + delay, kind: 'action' };
          room.botPlans.set(planKey, plan);
        }
        if (now >= plan.dueAt || now >= eng.deadline - 120) {
          const persona = p.persona ?? 'strategic';
          const action = chooseBotAction(view, pid, persona, this.botRngFor(room));
          room.botPlans.delete(planKey);
          if (action !== null) eng.submit(pid, action, now);
        }
      }
    }

    // bot chat in negotiation / discussion phases
    const chatOk = this.chatEnabledStep(eng);
    if (chatOk) {
      for (const p of eng.players) {
        if (!p.isBot || p.eliminated) continue;
        const planKey = `${phaseKey}:${p.id}:c`;
        const existing = room.botPlans.get(planKey);
        if (existing) {
          if (now >= existing.dueAt) {
            if (now - room.lastBotChatAt < 1200 || room.botChatSent >= 3) {
              existing.dueAt = now + 700;
            } else {
              room.botPlans.delete(planKey);
              this.botChat(room, p.id, now, chatOk);
            }
          }
          continue;
        }
        if (room.botChatSent + room.botChatScheduled >= 3) continue;
        if (eng.deadline - now < 1400) continue;
        const rng = this.botRngFor(room);
        const persona = p.persona ?? 'strategic';
        const pTalk = persona === 'manipulative' || persona === 'diplomatic' ? 0.016 : 0.009;
        if (rng.chance(pTalk)) {
          const maxDelay = Math.min(Math.max(300, eng.deadline - now - 800), 8000);
          const dueAt = now + 500 + Math.floor(rng.next() * Math.max(200, maxDelay - 500));
          room.botPlans.set(planKey, { dueAt, kind: 'chat' });
          room.botChatScheduled++;
        }
      }
    }
  }

  private chatEnabledStep(eng: MatchEngine): 'public' | 'pair' | null {
    const kind = eng.getRoundKind();
    const step = eng.step;
    if (step === 'discussion') return kind === 'finalBetrayal' ? 'pair' : 'public';
    if (step === 'action' && (kind === 'greed' || kind === 'auction')) return 'public';
    if (step === 'action' && kind === 'betrayal') return 'pair';
    if (step === 'decision' && kind === 'finalBetrayal') return 'pair';
    if (step === 'voting' && kind === 'finalJudgment') return 'public';
    return null;
  }

  private botChat(room: Room, pid: string, now: number, mode: 'public' | 'pair' | null) {
    const eng = room.engine;
    if (!eng || !mode) return;
    const p = eng.getPlayer(pid);
    if (!p || p.eliminated) return;
    const view = eng.viewFor(pid);
    const text = pickBotMessage(view, pid, p.persona ?? 'strategic', this.botRngFor(room), room.lastBotMessage.get(pid) ?? null);
    if (!text || text.length > 140) return;
    let channel: ChatChannel = 'public';
    let to: ChatLogEntry['to'] = 'public';
    if (mode === 'pair') {
      const partner = eng.partnerOf(pid);
      if (!partner) return;
      channel = 'pair';
      to = [pid, partner].filter((id) => !eng.getPlayer(id)!.isBot);
      if (to.length === 0) return;
    }
    const msg: ChatMessage = {
      id: this.newId('c'), channel, playerId: pid, name: p.name, character: p.character,
      text, ts: now, isBot: true,
    };
    room.lastBotMessage.set(pid, text);
    room.lastBotChatAt = now;
    room.botChatSent++;
    this.pushChat(room, msg, to);
    this.emitChat(room, msg, to);
  }

  // ---------- main tick ----------
  tick() {
    const now = Date.now();
    for (const room of [...this.rooms.values()]) {
      // quick play auto-start (paused while draining for a deployment)
      if (room.type === 'quick' && room.status === 'lobby' && !this.draining) {
        const connected = [...room.members.values()].filter((m) => m.connected);
        if (connected.length >= 10) {
          this.startMatch(room);
        } else if (room.firstHumanAt && connected.length >= 1 && now - room.firstHumanAt >= room.quickWaitMs) {
          this.startMatch(room);
        }
      }
      // lobby cleanup: remove disconnected humans after grace
      if (room.status === 'lobby') {
        for (const m of [...room.members.values()]) {
          if (!m.connected && m.disconnectedAt && now - m.disconnectedAt > this.config.lobbyDisconnectGraceMs) {
            room.members.delete(m.id);
            if (this.playerRoom.get(m.id) === room.id) this.playerRoom.delete(m.id);
            if (room.hostId === m.id) this.transferHost(room);
          }
        }
        for (const s of [...room.spectators.values()]) {
          if (!s.connected && s.disconnectedAt && now - s.disconnectedAt > this.config.lobbyDisconnectGraceMs) {
            room.spectators.delete(s.id);
            if (this.playerRoom.get(s.id) === room.id) this.playerRoom.delete(s.id);
          }
        }
        if (room.members.size === 0) { this.rooms.delete(room.id); continue; }
        const hash = JSON.stringify(this.lobbyViewFor(room, null));
        if (hash !== room.lastLobbyHash) { room.lastLobbyHash = hash; this.broadcastLobby(room); }
        continue;
      }
      // spectators cleanup
      for (const s of [...room.spectators.values()]) {
        if (!s.connected && s.disconnectedAt && now - s.disconnectedAt > this.config.lobbyDisconnectGraceMs) {
          room.spectators.delete(s.id);
          if (this.playerRoom.get(s.id) === room.id) this.playerRoom.delete(s.id);
        }
      }
      if (room.status === 'playing' && room.engine) {
        const eng = room.engine;
        this.runBots(room, now);
        const changed = eng.tick(now);
        if (eng.step === 'results' && !room.resultPersisted) {
          void this.finalizeMatch(room, now);
        } else if (changed || eng.version !== room.lastStateVersion || now - room.lastBroadcastAt > 2000) {
          this.broadcastState(room);
        }
      } else if (room.status === 'finished') {
        if (room.finalizedAt && now - room.finalizedAt > this.config.roomTtlMs) {
          for (const m of room.members.keys()) if (this.playerRoom.get(m) === room.id) this.playerRoom.delete(m);
          for (const s of room.spectators.keys()) if (this.playerRoom.get(s) === room.id) this.playerRoom.delete(s);
          this.rooms.delete(room.id);
        }
      }
    }
  }

  private async finalizeMatch(room: Room, now: number) {
    const eng = room.engine!;
    const results = eng.results!;
    room.resultPersisted = true;
    room.status = 'finished';
    room.endedAt = now;
    room.finalizedAt = now;
    room.lastActivity = now;
    let persist: Record<string, { xpGained: number; newAchievements: string[] }> = {};
    try {
      persist = await this.store.recordMatch({
        roomCode: room.code,
        results,
        ledger: eng.ledger,
        guestIdFor: (pid) => (eng.getPlayer(pid)?.isBot ? null : pid),
        rivalBetrayed: (pid) => eng.finalRivalBetrayedMe(pid),
      });
    } catch (err) {
      console.error('[db] recordMatch failed:', (err as Error).message);
    }
    for (const [playerId, info] of Object.entries(persist)) {
      const m = room.members.get(playerId);
      if (!m || !m.socketId) continue;
      const sock = this.io.sockets.sockets.get(m.socketId);
      if (!sock) continue;
      let profile = null;
      try { profile = await this.store.getProfile(playerId); } catch (err) { console.error('[db] profile reload failed:', (err as Error).message); }
      if (profile) sock.emit('profile', profile);
      if (info.newAchievements.length > 0) {
        const names = info.newAchievements.map((k) => ACHIEVEMENTS.find((a) => a.key === k)?.name ?? k).join(', ');
        sock.emit('toast', { text: `Achievement unlocked: ${names}`, kind: 'gold' });
      }
    }
    this.track('match_complete', null, {
      mode: results.mode, durationMs: results.durationMs, humans: results.humanCount,
    }, results.matchId);
    this.broadcastState(room, true);
    this.broadcastLobby(room);
    room.lastActivity = now;
  }

  // ---------- stats / auth API helpers ----------
  async onlineStats(): Promise<OnlineStats> {
    let onlineHumans = 0;
    for (const sock of this.io.sockets.sockets.values()) {
      if ((sock as any).data?.guestId) onlineHumans++;
    }
    let openRooms = 0, liveMatches = 0, humansInMatches = 0;
    for (const room of this.rooms.values()) {
      if (room.status === 'lobby' && room.type !== 'practice') openRooms++;
      if (room.status === 'playing' && room.engine) {
        liveMatches++;
        humansInMatches += room.engine.players.filter((p) => !p.isBot).length;
      }
    }
    const db = await this.store.counts();
    return {
      onlineHumans, openRooms, liveMatches, humansInMatches,
      matchesPlayedToday: db.matchesPlayedToday,
      matchesPlayedTotal: db.matchesPlayedTotal,
      competitiveMatchesTotal: db.competitiveMatchesTotal,
    };
  }

  rateLimitLogin(key: string): boolean {
    const now = Date.now();
    const rec = this.loginAttempts.get(key);
    if (!rec || now > rec.resetAt) { this.loginAttempts.set(key, { count: 1, resetAt: now + 60000 }); return true; }
    if (rec.count >= 8) return false;
    rec.count++;
    return true;
  }

  // Resolve a guest token to the current room's views (used by HTTP API and tests).
  viewsFor(guestId: string): { roomId: string | null; lobby: LobbyView | null; match: PublicState | null } {
    const roomId = this.playerRoom.get(guestId) ?? null;
    if (!roomId) return { roomId: null, lobby: null, match: null };
    const room = this.rooms.get(roomId);
    if (!room) return { roomId: null, lobby: null, match: null };
    const spectator = room.spectators.has(guestId) || !room.members.has(guestId);
    return { roomId, lobby: this.lobbyViewFor(room, guestId, spectator), match: this.stateFor(room, guestId, spectator) };
  }

  characterFor(guestId: string): number {
    return this.characterByGuest.get(guestId) ?? 0;
  }
}

export function getPickCharacter(id: number) { return getCharacter(id); }
