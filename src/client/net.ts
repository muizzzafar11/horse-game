import { io, type Socket } from 'socket.io-client';
import { useApp } from './store';
import { cap, safeStorageSet } from './util';

// Backend origin. Empty string = same origin (single-server mode and the local dev proxy).
// The Cloudflare Pages build sets VITE_SERVER_URL to the Oracle server URL.
const RAW_SERVER_URL = ((import.meta as any).env?.VITE_SERVER_URL as string | undefined) ?? '';
export const SERVER_URL = RAW_SERVER_URL.trim().replace(/\/+$/, '');
export function apiUrl(path: string): string { return SERVER_URL + path; }

let socket: Socket | null = null;
let authInFlight = false;
let profileTimer: number | null = null;

const ERRORS: Record<string, string> = {
  room_not_found: 'Room not found. Check the code.',
  room_full: 'That room is full.',
  kicked: 'You were removed from that room.',
  need_ten_humans: 'This room has bots disabled: it needs 10 human players to start.',
  host_only: 'Only the host can do that.',
  auth_only: 'Sign in first.',
  not_authenticated: 'Session not ready yet. Try again.',
  slow_down: 'Slow down a moment.',
  deadline: 'Too late — the timer ran out.',
  already_submitted: 'Your decision is already locked.',
  invalid_option: 'That choice is not valid right now.',
  invalid_vote: 'That vote is not valid.',
  invalid_bid: 'That bid is not valid.',
  phase_closed: 'This phase is closed.',
  not_eligible: 'You cannot act in this phase.',
  server_busy: 'The vault is full right now. Try again in a moment.',
  server_draining: 'The server is restarting soon. Try again in a moment.',
  offline: 'Connection lost. Reconnecting…',
  timeout: 'The server did not answer. Try again.',
  bad_username: 'Username must be 3-16 characters: a-z, 0-9, underscore.',
  bad_password: 'Password must be at least 6 characters.',
  invalid_credentials: 'Wrong username or password.',
  not_rematchable: 'Practice matches cannot be rematched. Start a new practice match.',
  match_not_finished: 'The match is still running.',
  no_match: 'No match is running.',
  server_error: 'Something went wrong. Try again.',
};

export function errText(code: string | undefined): string {
  if (!code) return ERRORS.server_error;
  return ERRORS[code] || code.replace(/_/g, ' ');
}

function emit(event: string, payload: unknown = {}): Promise<any> {
  return new Promise((resolve) => {
    if (!socket || !socket.connected) { resolve({ ok: false, error: 'offline' }); return; }
    socket.timeout(9000).emit(event, payload, (err: Error | null, res: any) => {
      if (err) resolve({ ok: false, error: 'timeout' });
      else resolve(res ?? { ok: false, error: 'no_response' });
    });
  });
}

function clearRouteUrl() {
  try {
    if (window.location.pathname !== '/') window.history.replaceState(null, '', '/');
  } catch { /* ignore */ }
}

async function handlePendingRoute() {
  const m = window.location.pathname.match(/^\/r\/([A-Za-z0-9]{4,10})\/?$/);
  if (!m) return;
  const code = m[1].toUpperCase();
  const st = useApp.getState();
  if (st.lobby || st.state) { clearRouteUrl(); return; }
  const res = await emit('room.join', { code });
  clearRouteUrl();
  if (!res.ok) st.addToast(errText(res.error), 'error');
}

async function authenticate() {
  if (!socket || authInFlight) return;
  authInFlight = true;
  try {
    const st = useApp.getState();
    const res = await emit('auth', { token: st.token || undefined, name: st.name || undefined });
    if (!res?.ok) { st.addToast('Could not reach the vault.', 'error'); return; }
    st.setSession(res.token, res.profile);
    // Re-apply the local identity (name + character) so it survives server restarts and new devices.
    const cur = useApp.getState();
    let nm = cap(cur.name || cur.profile?.name || '', 16);
    if (!nm) nm = 'Player ' + Math.floor(100 + Math.random() * 900);
    const ch = Number.isInteger(cur.character) ? cur.character : Math.floor(Math.random() * 16);
    const setRes = await emit('profile.set', { name: nm, character: ch });
    cur.applyIdentity(nm, ch, setRes.ok ? setRes.profile : undefined);
    if (res.state) useApp.getState().setState(res.state);
    if (res.lobby) useApp.getState().setLobby(res.lobby);
    useApp.setState({ authed: true });
    await handlePendingRoute();
  } finally {
    authInFlight = false;
  }
}

export function initNet(): Socket {
  if (socket) return socket;
  const s = SERVER_URL
    ? io(SERVER_URL, { autoConnect: false, reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 4000, timeout: 10000 })
    : io({ autoConnect: false, reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 4000, timeout: 10000 });
  socket = s;
  s.on('connect', () => {
    useApp.setState({ connected: true });
    void authenticate();
  });
  s.on('disconnect', () => { useApp.setState({ connected: false }); });
  s.on('room', (v: any) => useApp.getState().setLobby(v));
  s.on('state', (v: any) => useApp.getState().setState(v));
  s.on('chat', (m: any) => useApp.getState().addChat(m));
  s.on('typing', (t: any) => useApp.getState().addTyping(t));
  s.on('toast', (t: any) => useApp.getState().addToast(String(t?.text || ''), t?.kind === 'gold' ? 'gold' : 'info'));
  s.on('profile', (p: any) => useApp.getState().setProfile(p));
  s.on('kicked', (k: any) => {
    const st = useApp.getState();
    st.clearRoom();
    st.addToast(k?.reason || 'You were removed from the room.', 'error');
  });
  s.on('connect_error', () => { useApp.setState({ connected: false }); });
  return s;
}

export async function ensureIdentity(): Promise<boolean> {
  const st = useApp.getState();
  if (!st.authed) return false;
  if (profileTimer) { window.clearTimeout(profileTimer); profileTimer = null; }
  let nm = cap(st.name, 16);
  if (!nm) {
    nm = 'Player ' + Math.floor(100 + Math.random() * 900);
    st.setName(nm);
  }
  const res = await emit('profile.set', { name: nm, character: useApp.getState().character });
  if (res.ok) useApp.getState().setProfile(res.profile);
  return true;
}

// Debounced identity sync used while typing a nickname or picking a character on the home screen.
export function queueProfileSync(immediate = false) {
  if (profileTimer) window.clearTimeout(profileTimer);
  profileTimer = window.setTimeout(() => {
    profileTimer = null;
    const st = useApp.getState();
    if (!st.authed) return;
    const nm = cap(st.name, 16);
    if (!nm) return;
    void emit('profile.set', { name: nm, character: st.character }).then((r) => {
      if (r?.ok) useApp.getState().setProfile(r.profile);
    });
  }, immediate ? 40 : 320);
}

async function finishLeave() {
  const st = useApp.getState();
  st.clearRoom();
  clearRouteUrl();
}

export const api = {
  connect() { if (socket) socket.connect(); },

  async quickPlay() {
    if (!(await ensureIdentity())) return { ok: false, error: 'not_authenticated' as const };
    const r = await emit('quick.play');
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async cancelQuick() {
    const r = await emit('quick.cancel');
    await finishLeave();
    return r;
  },
  async practice() {
    if (!(await ensureIdentity())) return { ok: false, error: 'not_authenticated' as const };
    const r = await emit('practice.start');
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async createRoom(opts: { bots?: boolean; durations?: 'normal' | 'fast' } = {}) {
    if (!(await ensureIdentity())) return { ok: false, error: 'not_authenticated' as const };
    const r = await emit('room.create', opts);
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async joinRoom(code: string) {
    if (!(await ensureIdentity())) return { ok: false, error: 'not_authenticated' as const };
    const r = await emit('room.join', { code: code.trim().toUpperCase() });
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async leaveRoom() {
    const r = await emit('room.leave');
    await finishLeave();
    return r;
  },
  async setSettings(patch: { bots?: boolean; durations?: 'normal' | 'fast' }) {
    const r = await emit('room.setSettings', patch);
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async kick(playerId: string) {
    const r = await emit('room.kick', { playerId });
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async start() {
    const r = await emit('room.start');
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async rematch() {
    const r = await emit('room.rematch');
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async action(action: unknown) {
    const r = await emit('match.action', { action });
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async chat(channel: 'public' | 'pair' | 'spectator', text: string) {
    const r = await emit('chat.send', { channel, text });
    if (!r.ok) useApp.getState().addToast(errText(r.error), 'error');
    return r;
  },
  async typing(channel: 'public' | 'pair' | 'spectator') {
    void emit('chat.typing', { channel });
  },
  async report(targetName: string, reason: string) {
    const r = await emit('player.report', { targetName, reason });
    useApp.getState().addToast(r.ok ? 'Report sent to the moderators.' : errText(r.error), r.ok ? 'info' : 'error');
    return r;
  },
  analytics(name: string, meta?: Record<string, unknown>) {
    void emit('analytics.event', { name, meta });
  },
  async register(username: string, password: string) {
    try {
      const res = await fetch(apiUrl('/api/register'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-guest-token': useApp.getState().token || '' },
        body: JSON.stringify({ username, password }),
      });
      const json = await res.json();
      if (json.ok) { useApp.getState().setProfile(json.profile); return { ok: true, profile: json.profile }; }
      return { ok: false, error: errText(json.error) };
    } catch { return { ok: false, error: errText('timeout') }; }
  },
  async login(username: string, password: string) {
    try {
      const res = await fetch(apiUrl('/api/login'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const json = await res.json();
      if (!json.ok) return { ok: false, error: errText(json.error) };
      // switch this browser to the account's guest session
      safeStorageSet('tn_token', json.token);
      useApp.setState({ token: json.token, profile: json.profile, lobby: null, state: null, chats: [] });
      const a = await emit('auth', { token: json.token });
      if (a?.ok) {
        useApp.getState().setSession(a.token, a.profile);
        useApp.getState().applyIdentity(a.profile.name || useApp.getState().name, useApp.getState().character, a.profile);
      }
      return { ok: true, profile: json.profile };
    } catch { return { ok: false, error: errText('timeout') }; }
  },
};
