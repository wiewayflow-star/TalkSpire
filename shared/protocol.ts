/**
 * Общий протокол обмена сообщениями между клиентом и signaling-сервером.
 * Используется и в /client, и в /server-signaling (через симлинк или npm-пакет workspace).
 *
 * Все сообщения — JSON-объекты с полем `type`.
 */

// ---------- Базовые сущности ----------

export interface UserInfo {
  id: string;          // uuid клиента (генерируется при создании "идентичности")
  nickname: string;
  countryCode?: string;    // ISO 3166-1 alpha-2, из geoip
  isTalking: boolean;
  isMuted: boolean;
  isDeafened: boolean;
  isAway: boolean;
  ping: number;            // ms
  channelId: string;
  avatarUrl?: string;
  badges?: string[];
}

export interface ChannelInfo {
  id: string;
  parentId: string | null; // null = корневой канал
  name: string;
  description?: string;
  passwordProtected: boolean;
  maxSlots: number;
  order: number;
}

export interface ServerInfo {
  id: string;
  name: string;
  iconUrl?: string;
  passwordProtected: boolean;
  maxSlots: number;
}

// ---------- Клиент -> Сервер ----------

export type ClientMessage =
  | { type: 'auth'; identityKey: string; nickname: string }
  | { type: 'join_server'; serverId: string; password?: string }
  | { type: 'leave_server' }
  | { type: 'join_channel'; channelId: string; password?: string }
  | { type: 'create_channel'; name: string; parentId: string | null; password?: string; maxSlots: number }
  | { type: 'delete_channel'; channelId: string }
  | { type: 'chat_message'; scope: 'server' | 'channel' | 'private'; targetId?: string; text: string }
  | { type: 'speak_start' }
  | { type: 'speak_stop' }
  | { type: 'mute_toggle'; muted: boolean }
  | { type: 'deafen_toggle'; deafened: boolean }
  | { type: 'kick'; userId: string; reason?: string }
  | { type: 'ban'; userId: string; reason?: string; durationSec?: number }
  | { type: 'whisper_start'; targets: string[] } // userIds или channelIds
  | { type: 'whisper_stop' }
  // WebRTC signaling relay (P2P mesh, до 4-6 участников)
  | { type: 'rtc_offer'; toUserId: string; sdp: string }
  | { type: 'rtc_answer'; toUserId: string; sdp: string }
  | { type: 'rtc_ice_candidate'; toUserId: string; candidate: RTCIceCandidateInit }
  | { type: 'ping'; clientTimestamp: number };

// ---------- Сервер -> Клиент ----------

export type ServerMessage =
  | { type: 'auth_ok'; user: UserInfo }
  | { type: 'auth_error'; reason: string }
  | { type: 'server_state'; server: ServerInfo; channels: ChannelInfo[]; users: UserInfo[] }
  | { type: 'user_joined'; user: UserInfo }
  | { type: 'user_left'; userId: string }
  | { type: 'user_updated'; user: Partial<UserInfo> & { id: string } }
  | { type: 'channel_created'; channel: ChannelInfo }
  | { type: 'channel_deleted'; channelId: string }
  | { type: 'chat_message'; scope: 'server' | 'channel' | 'private'; fromUserId: string; targetId?: string; text: string; ts: number }
  | { type: 'kicked'; reason?: string }
  | { type: 'banned'; reason?: string; until?: number }
  | { type: 'rtc_offer'; fromUserId: string; sdp: string }
  | { type: 'rtc_answer'; fromUserId: string; sdp: string }
  | { type: 'rtc_ice_candidate'; fromUserId: string; candidate: RTCIceCandidateInit }
  | { type: 'pong'; clientTimestamp: number; serverTimestamp: number }
  | { type: 'error'; message: string };

// Минимальный тип, чтобы shared/protocol.ts компилировался без DOM-либы на сервере
export interface RTCIceCandidateInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}
