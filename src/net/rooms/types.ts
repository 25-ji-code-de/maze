/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 房间（房间大厅 / ManagedRoom）的线上类型与纯函数。
 * 权威实现：nightcord/backend/src/rooms/*（protocol.ts、directory.ts、room.ts）。
 *
 * 两套房间体系互不相通：
 *   - ManagedRoom（r_ + 32hex）：/api/rooms/*，WS /api/rooms/<id>/websocket（auth 帧起手）
 *   - 旧 ChatRoom：官方频道 [a-z0-9-]{1,32} 或 64 位 hex 私密房，走 /api/room/<id>/websocket
 */

export type RoomSummary = {
  id: string;
  name: string;
  description: string;
  kind: 'community' | 'official';
  discoverability: 'listed' | 'unlisted';
  joinPolicy: 'open' | 'invite';
  visibilityPolicy: 'online' | 'offline' | 'hidden';
  ownerId: string;
  status: 'active' | 'archived';
  revision: number;
};

export type OfficialChannel = {
  id: string;
  name: string;
  description: string;
  kind: 'official';
};

export type LobbyRoom = {
  id: string;
  name: string;
  description: string;
  listed_at: number;
};

export type MyRoom = { id: string; name: string };

export type RoomConfig = {
  mode: 'on' | 'read-only' | 'off' | string;
  create: boolean;
  discovery: boolean;
  official: OfficialChannel[];
};

export type RoomRole = 'owner' | 'member' | null;

export type RoomVisibility = 'online' | 'offline' | 'hidden';

/** ManagedRoom 线上消息（backend/src/rooms/messages.ts 的 message()）。 */
export type RoomMessage = {
  seq: number;
  senderId: string;
  sender?: { id?: string; displayName?: string; avatarUrl?: string | null };
  clientMessageId: string;
  timestamp: number;
  kind: 'text' | 'sticker';
  text: string;
  replyTo?: number;
};

/** 旧频道没有元数据，上游在 room-view.js 里硬编码了两个显示名。 */
const LEGACY_ROOM_LABELS: Record<string, string> = {
  'nightcord-default': '作业',
  'nightcord-test': '测试',
};

export function legacyRoomLabel(id: string): string {
  return LEGACY_ROOM_LABELS[id] || id;
}

export const MANAGED_ROOM_ID = /^r_[a-f0-9]{32}$/;
export const LEGACY_PRIVATE_ROOM_ID = /^[a-f0-9]{64}$/;
export const OFFICIAL_ROOM_ID = /^[a-z0-9-]{1,32}$/;

export type RoomTarget =
  | { kind: 'managed'; id: string; secret?: string }
  | { kind: 'legacy'; id: string };

/**
 * 把用户输入（房间 id、邀请链接、分享链接）解析成可进入的目标。
 * 上游链接格式：https://<web>/?room=<id>#invite=<64hex>
 */
export function parseRoomTarget(input: string): RoomTarget | null {
  const raw = input.trim();
  if (!raw) return null;

  let id = raw;
  let secret: string | undefined;

  const hashAt = raw.indexOf('#invite=');
  if (hashAt >= 0) {
    secret = raw.slice(hashAt + '#invite='.length).split(/[&#]/)[0];
    id = raw.slice(0, hashAt);
  }
  const queryAt = id.indexOf('?room=');
  if (queryAt >= 0) id = id.slice(queryAt + '?room='.length).split(/[&#]/)[0];
  else if (id.startsWith('http')) {
    // 只带 ?room= 的分享链接（前面已处理带 hash 的形式）
    const match = /[?&]room=([^&#]+)/.exec(id);
    if (match) id = match[1];
  }
  id = decodeURIComponent(id).toLowerCase();

  if (MANAGED_ROOM_ID.test(id)) {
    return secret && /^[a-f0-9]{64}$/.test(secret) ? { kind: 'managed', id, secret } : { kind: 'managed', id };
  }
  if (LEGACY_PRIVATE_ROOM_ID.test(id)) return { kind: 'legacy', id };
  if (OFFICIAL_ROOM_ID.test(id)) return { kind: 'legacy', id };
  return null;
}

/** 与上游 rooms.js 的 error 文案对齐。 */
const ROOM_ERRORS: Record<string, string> = {
  login_required: '登录已失效，请重新登录 SEKAI Pass。',
  auth_unavailable: '登录服务暂时不可用，请稍后重试。',
  rooms_disabled: '房间功能暂未开放。',
  rooms_read_only: '房间暂时只读。',
  discovery_paused: '房间大厅暂时关闭。',
  creation_paused: '暂时不能创建房间。',
  creation_quota: '今天创建的房间太多了，请稍后再试。',
  request_id_conflict: '这次创建已经提交过，请刷新列表确认。',
  invalid_room: '房间参数不合法。',
  invalid_cursor: '列表游标无效，请刷新。',
  invalid_account: '账号格式不对。',
  not_found: '无法访问此房间。',
  room_full: '房间人数已满。',
  owner_required: '只有房主可以这样做。',
  transfer_required: '房主需要先转让房间才能离开。',
  invite_unavailable: '邀请链接已失效。',
  invite_limit: '邀请太多了，请稍后再试。',
  room_archived: '房间已归档。',
  visibility_confirmation_required: '需要先确认房间显示规则。',
  room_visibility_forbidden: '当前身份不能进入这个房间。',
  rate_limited: '操作太快了，请稍后重试。',
  method_not_allowed: '不支持的操作。',
  room_capacity: '这个房间的消息存储已满。',
  daily_limit: '今天在这个房间发言太多了。',
  message_repeated: '相似内容发送过于频繁，请稍后再试。',
  rooms_unavailable: '房间服务暂时不可用。',
  service_unavailable: '房间服务暂时不可用。',
};

export function roomErrorMessage(code: string | undefined | null): string {
  if (!code) return '操作未完成，请检查网络后重试。';
  return ROOM_ERRORS[code] || '操作未完成，请检查网络后重试。';
}

export class RoomError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfter?: number;

  constructor(code: string, status = 0, retryAfter?: number) {
    super(roomErrorMessage(code));
    this.name = 'RoomError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** 分页 cursor 是 `listed_at:roomId`；非法值让服务端 400，这里先挡一层。 */
export function publicCursor(page: { rooms?: LobbyRoom[]; cursor?: string | null }): string | null {
  const next = page.cursor ?? null;
  if (next === null) return null;
  if (typeof next !== 'string' || next.length === 0 || next.length > 200) return null;
  return next;
}
