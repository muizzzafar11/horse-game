// Network protocol types shared by server and client.
import type { ActionValue, BotPersona, MatchMode, PlayerResult, PublicState, MatchResults } from '../engine/types';

export type ChatChannel = 'public' | 'pair' | 'spectator' | 'system';

export interface ChatMessage {
  id: string;
  channel: ChatChannel;
  playerId: string | null;
  name: string;
  character: number;
  text: string;
  ts: number;
  isBot?: boolean;
}

export interface LobbyMember {
  id: string;
  name: string;
  character: number;
  connected: boolean;
  isHost: boolean;
  isYou: boolean;
}

export interface LobbySpectator {
  id: string;
  name: string;
}

export interface LobbyView {
  roomId: string;
  code: string | null;
  type: 'quick' | 'private' | 'practice';
  status: 'lobby' | 'playing' | 'finished';
  hostId: string | null;
  settings: { bots: boolean; durations: 'normal' | 'fast' };
  members: LobbyMember[];
  spectators: LobbySpectator[];
  you: { id: string; isHost: boolean; isSpectator: boolean } | null;
  fillWaitMs: number;
  searchStartedAt: number | null;
  matchMode: MatchMode | null;
  inviteUrl: string | null;
}

export interface GuestStats {
  matches: number;
  rankedMatches: number;
  wins: number;
  finals: number;
  totalSecured: number;
  bestSecured: number;
  betrayals: number;
  betrayalsSucceeded: number;
  cooperative: number;
  votesReceived: number;
}

export interface GuestProfile {
  id: string;
  name: string;
  username: string | null;
  xp: number;
  level: number;
  achievements: string[];
  stats: GuestStats;
}

export interface AuthResult {
  ok: true;
  token: string;
  profile: GuestProfile;
  roomId: string | null;
  lobby: LobbyView | null;
  match: PublicState | null;
}

export interface Ack { ok: boolean; error?: string; [k: string]: unknown }

export interface LeaderboardRow {
  rank: number;
  name: string;
  value: number;
  matches: number;
  extra: string;
}

export interface LeaderboardResponse {
  period: string;
  category: string;
  rows: LeaderboardRow[];
  note: string;
}

export interface OnlineStats {
  onlineHumans: number;
  openRooms: number;
  liveMatches: number;
  humansInMatches: number;
  matchesPlayedToday: number;
  matchesPlayedTotal: number;
  competitiveMatchesTotal: number;
}

export interface BotInfo {
  persona: BotPersona;
  label: string;
}

export type {
  ActionValue, PublicState, MatchResults, PlayerResult,
};
