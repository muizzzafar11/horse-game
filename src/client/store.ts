import { create } from 'zustand';
import type { PublicState, ChatMessage, GuestProfile, LobbyView } from '../shared/protocol';
import { safeStorageGet, safeStorageSet, prefersReducedMotion, cap } from './util';

export type ModalKind = 'how' | 'leaderboard' | 'settings' | 'account' | 'join' | null;

export interface Settings {
  master: number;
  sfx: number;
  music: number;
  muted: boolean;
  reducedMotion: boolean;
}

export interface ToastItem {
  id: number;
  text: string;
  kind: 'info' | 'gold' | 'error';
}

export interface TypingItem {
  channel: string;
  playerId: string;
  name: string;
  until: number;
}

const DEFAULT_SETTINGS: Settings = {
  master: 0.8, sfx: 0.85, music: 0.35, muted: false,
  reducedMotion: prefersReducedMotion(),
};

function loadSettings(): Settings {
  try {
    const raw = safeStorageGet('tn_settings');
    if (!raw) return DEFAULT_SETTINGS;
    const p = JSON.parse(raw);
    return {
      master: typeof p.master === 'number' ? p.master : DEFAULT_SETTINGS.master,
      sfx: typeof p.sfx === 'number' ? p.sfx : DEFAULT_SETTINGS.sfx,
      music: typeof p.music === 'number' ? p.music : DEFAULT_SETTINGS.music,
      muted: !!p.muted,
      reducedMotion: typeof p.reducedMotion === 'boolean' ? p.reducedMotion : DEFAULT_SETTINGS.reducedMotion,
    };
  } catch { return DEFAULT_SETTINGS; }
}

function loadIdentity(): { name: string; character: number | null; token: string | null } {
  let name = '';
  let character: number | null = null;
  try {
    const raw = safeStorageGet('tn_identity');
    if (raw) {
      const p = JSON.parse(raw);
      if (typeof p.name === 'string') name = p.name;
      if (Number.isInteger(p.character) && p.character >= 0 && p.character < 16) character = p.character;
    }
  } catch { /* ignore */ }
  if (character === null) character = Math.floor(Math.random() * 16);
  return { name, character, token: safeStorageGet('tn_token') };
}

const ident = loadIdentity();

interface AppStore {
  connected: boolean;
  authed: boolean;
  token: string | null;
  profile: GuestProfile | null;
  lobby: LobbyView | null;
  state: PublicState | null;
  chats: ChatMessage[];
  chatsMatchId: string | null;
  typings: TypingItem[];
  toasts: ToastItem[];
  settings: Settings;
  name: string;
  character: number;
  modal: ModalKind;
  joinPrefill: string;
  chatOpen: boolean;
  chatUnread: number;
  clockOffset: number;
  mutedIds: string[];

  setConnected(v: boolean): void;
  setSession(token: string, profile: GuestProfile | null): void;
  setProfile(profile: GuestProfile | null): void;
  applyIdentity(name: string, character: number, profile?: GuestProfile | null): void;
  setLobby(v: LobbyView | null): void;
  setState(v: PublicState | null): void;
  clearRoom(): void;
  setCharacter(i: number): void;
  setName(name: string): void;
  persistIdentity(): void;
  addChat(m: ChatMessage): void;
  addTyping(t: { channel: string; playerId: string; name: string }): void;
  pruneTypings(): void;
  addToast(text: string, kind?: ToastItem['kind']): void;
  dismissToast(id: number): void;
  updateSettings(patch: Partial<Settings>): void;
  openModal(m: ModalKind, prefill?: string): void;
  closeModal(): void;
  setChatOpen(open: boolean): void;
  setUnread(n: number): void;
  toggleMute(playerId: string): void;
  serverNow(): number;
}

let toastSeq = 1;

export const useApp = create<AppStore>((set, get) => ({
  connected: false,
  authed: false,
  token: ident.token,
  profile: null,
  lobby: null,
  state: null,
  chats: [],
  chatsMatchId: null,
  typings: [],
  toasts: [],
  settings: loadSettings(),
  name: ident.name,
  character: ident.character as number,
  modal: null,
  joinPrefill: '',
  chatOpen: false,
  chatUnread: 0,
  clockOffset: 0,
  mutedIds: [],

  setConnected(v) { set({ connected: v }); },
  setSession(token, profile) {
    safeStorageSet('tn_token', token);
    const cur = get();
    const name = cur.name || cap(profile?.name || '', 16);
    set({ token, profile, name });
    get().persistIdentity();
  },
  setProfile(profile) { set({ profile }); },
  applyIdentity(name, character, profile) {
    set({ name, character, ...(profile !== undefined ? { profile } : {}) });
    get().persistIdentity();
  },
  setLobby(v) {
    if (!v) { set({ lobby: null }); return; }
    if (v.status === 'lobby') {
      set({ lobby: v, state: null, chats: [], chatsMatchId: null, chatUnread: 0 });
    } else {
      set({ lobby: v });
    }
  },
  setState(v) {
    if (!v) { set({ state: null }); return; }
    const prev = get().state;
    const offset = v.serverNow - Date.now();
    if (prev && prev.matchId !== v.matchId) {
      set({ state: v, chats: [], chatsMatchId: v.matchId, clockOffset: offset, chatUnread: 0, typings: [] });
    } else {
      set({ state: v, chatsMatchId: v.matchId, clockOffset: offset });
    }
  },
  clearRoom() {
    set({ lobby: null, state: null, chats: [], chatsMatchId: null, chatUnread: 0, typings: [], modal: null });
  },
  setCharacter(i) {
    set({ character: Math.max(0, Math.min(15, i)) });
    get().persistIdentity();
  },
  setName(name) { set({ name: name.slice(0, 16) }); get().persistIdentity(); },
  persistIdentity() {
    const { name, character } = get();
    safeStorageSet('tn_identity', JSON.stringify({ name, character }));
  },
  addChat(m) {
    const cur = get();
    if (cur.chats.some((c) => c.id === m.id)) return;
    const chats = [...cur.chats, m];
    if (chats.length > 160) chats.splice(0, chats.length - 160);
    const myId = cur.state?.you?.id ?? cur.lobby?.you?.id ?? cur.profile?.id ?? null;
    const mine = m.playerId !== null && m.playerId === myId;
    const isSystem = m.channel === 'system';
    const unread = !cur.chatOpen && !mine && !isSystem ? cur.chatUnread + 1 : cur.chatUnread;
    set({ chats, chatUnread: unread });
  },
  addTyping(t) {
    const now = Date.now();
    const list = get().typings.filter((x) => !(x.channel === t.channel && x.playerId === t.playerId) && x.until > now);
    list.push({ ...t, until: now + 2600 });
    set({ typings: list.slice(-8) });
  },
  pruneTypings() {
    const now = Date.now();
    const list = get().typings;
    if (list.some((t) => t.until <= now)) set({ typings: list.filter((t) => t.until > now) });
  },
  addToast(text, kind = 'info') {
    const id = toastSeq++;
    set({ toasts: [...get().toasts.slice(-3), { id, text, kind }] });
    window.setTimeout(() => get().dismissToast(id), kind === 'error' ? 4200 : 3200);
  },
  dismissToast(id) { set({ toasts: get().toasts.filter((t) => t.id !== id) }); },
  updateSettings(patch) {
    const settings = { ...get().settings, ...patch };
    set({ settings });
    safeStorageSet('tn_settings', JSON.stringify(settings));
  },
  openModal(m, prefill = '') { set({ modal: m, joinPrefill: prefill }); },
  closeModal() { set({ modal: null }); },
  setChatOpen(open) { set({ chatOpen: open, ...(open ? { chatUnread: 0 } : {}) }); },
  setUnread(n) { set({ chatUnread: n }); },
  toggleMute(playerId) {
    const list = get().mutedIds;
    set({ mutedIds: list.includes(playerId) ? list.filter((x) => x !== playerId) : [...list, playerId] });
  },
  serverNow() { return Date.now() + get().clockOffset; },
}));
