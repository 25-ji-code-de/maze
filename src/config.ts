/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { getKey, setKey } from './db';

/** 直连官方上游，还是连自己的中继（两套协议，见 src/net/）。 */
export type ConnectionMode = 'direct' | 'relay';

/** 配色，对齐上游 nightcord-palette（appearance.js 三选一）。 */
export type PaletteId = 'gray-purple' | 'indigo' | 'plum-orchid';

export const PALETTE_IDS: readonly PaletteId[] = ['gray-purple', 'indigo', 'plum-orchid'];

export type Settings = {
  mode: ConnectionMode;
  /** 直连模式的上游地址 */
  upstreamOrigin: string;
  /** 访客昵称；上游只接受 1–32 字符。空串表示还没生成 */
  name: string;
  /** wss://<你的中继>/v1/ws，仅中继模式使用 */
  relayUrl: string;
  /** `<deviceId>:<token>`，由 relay 的 scripts/register.mjs 生成，仅中继模式使用 */
  auth: string;
  /** 当前打开的房间；私聊房是 64 位 hex */
  room: string;
  /** 订阅的全部房间；至少包含 room */
  rooms: string[];
  /** 是否弹通知 */
  notifications: boolean;
  /** 通知范围：全部消息，还是只有 @我 的 */
  notifyMode: 'all' | 'mention';
  /** 外观配色（全局） */
  palette: PaletteId;
  /** 全局显示 SEKAI 原始正文（调试用；上游网页无此开关） */
  showRaw: boolean;
};

/** 官方聊天后端。 */
export const DEFAULT_UPSTREAM_ORIGIN = 'wss://chat.nightcord.de5.net';
/** 上游握手校验的 Origin，必须在这个白名单里，否则直接 403。 */
export const WEB_ORIGIN = 'https://nightcord.de5.net';

export const DEFAULT_SETTINGS: Settings = {
  mode: 'direct',
  upstreamOrigin: DEFAULT_UPSTREAM_ORIGIN,
  name: '',
  relayUrl: '',
  auth: '',
  room: 'nightcord-default',
  rooms: ['nightcord-default'],
  notifications: true,
  notifyMode: 'all',
  palette: 'gray-purple',
  showRaw: false,
};

/** 与 relay 的 rooms.mjs / 上游正则 `[a-z0-9-]{1,32}` 保持一致的房间名规范化。 */
export function normalizeRoom(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').replace(/_/g, '-').toLowerCase();
}

export function parseAuth(auth: string): { deviceId: string; token: string } | null {
  const index = auth.indexOf(':');
  if (index <= 0 || index === auth.length - 1) return null;
  return { deviceId: auth.slice(0, index), token: auth.slice(index + 1) };
}

/** 上游正文上限；真值在 limits.ts（那边不依赖任何东西，便于单测）。 */
export { MESSAGE_MAX_LENGTH } from './limits';

/** 访客昵称的长度上下限，与上游 `Name must contain 1 to 32 characters.` 对齐。 */
export const NAME_MAX_LENGTH = 32;

export function isConfigured(settings: Settings): boolean {
  if (!settings.room) return false;
  if (settings.mode === 'direct') {
    return /^wss?:\/\//.test(settings.upstreamOrigin) && settings.name.trim().length > 0;
  }
  return /^wss?:\/\//.test(settings.relayUrl) && parseAuth(settings.auth) !== null;
}

/** 默认访客昵称。上游不校验重名，给个随机后缀免得一堆同名访客互相误判。 */
export function randomGuestName(): string {
  return `旅人${Math.floor(1000 + Math.random() * 9000)}`;
}

export async function loadSettings(): Promise<Settings> {
  const raw = await getKey('settings');
  if (!raw) {
    const fresh = { ...DEFAULT_SETTINGS, name: randomGuestName() };
    await setKey('settings', JSON.stringify(fresh));
    return fresh;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const merged: Settings = { ...DEFAULT_SETTINGS, ...parsed };
    // 旧版本只有中继一种连接：已经配过中继的老用户继续走中继，
    // 不能因为默认值改了就把他静默切到直连、换掉他房间里的身份。
    if (!parsed.mode) merged.mode = parseAuth(merged.auth) ? 'relay' : 'direct';
    // 旧版本只存了单个 room，这里补齐 rooms 并保证自洽
    const rooms = Array.isArray(parsed.rooms) && parsed.rooms.length ? parsed.rooms : [merged.room];
    const normalized = Array.from(new Set(rooms.map(normalizeRoom).filter(Boolean)));
    if (!normalized.includes(merged.room)) normalized.unshift(merged.room);
    merged.rooms = normalized;
    if (!PALETTE_IDS.includes(merged.palette)) merged.palette = 'gray-purple';
    if (typeof merged.showRaw !== 'boolean') merged.showRaw = false;

    let dirty = merged.mode !== parsed.mode || merged.palette !== parsed.palette;
    if (merged.mode === 'direct' && !merged.name.trim()) {
      merged.name = randomGuestName();
      dirty = true;
    }
    // 昵称落盘一次就固定：每次开 App 都换名字会让房间里的人认不出你
    if (dirty) await setKey('settings', JSON.stringify(merged));
    return merged;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await setKey('settings', JSON.stringify(settings));
}
