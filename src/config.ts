/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { getKey, setKey } from './db';

export type Settings = {
  /** wss://<你的中继>/v1/ws */
  relayUrl: string;
  /** `<deviceId>:<token>`，由 relay 的 scripts/register.mjs 生成 */
  auth: string;
  /** 当前打开的房间；私聊房是 64 位 hex */
  room: string;
  /** 订阅的全部房间；至少包含 room */
  rooms: string[];
  /** 是否弹通知 */
  notifications: boolean;
  /** 通知范围：全部消息，还是只有 @我 的 */
  notifyMode: 'all' | 'mention';
};

export const DEFAULT_SETTINGS: Settings = {
  relayUrl: '',
  auth: '',
  room: 'nightcord-default',
  rooms: ['nightcord-default'],
  notifications: true,
  notifyMode: 'all',
};

/** 与 relay 的 rooms.mjs 保持一致的房间名规范化。 */
export function normalizeRoom(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').replace(/_/g, '-').toLowerCase();
}

export function parseAuth(auth: string): { deviceId: string; token: string } | null {
  const index = auth.indexOf(':');
  if (index <= 0 || index === auth.length - 1) return null;
  return { deviceId: auth.slice(0, index), token: auth.slice(index + 1) };
}

export function isConfigured(settings: Settings): boolean {
  return /^wss?:\/\//.test(settings.relayUrl) && parseAuth(settings.auth) !== null && !!settings.room;
}

export async function loadSettings(): Promise<Settings> {
  const raw = await getKey('settings');
  if (!raw) return DEFAULT_SETTINGS;
  try {
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const merged = { ...DEFAULT_SETTINGS, ...parsed };
    // 旧版本只存了单个 room，这里补齐 rooms 并保证自洽
    const rooms = Array.isArray(parsed.rooms) && parsed.rooms.length ? parsed.rooms : [merged.room];
    const normalized = Array.from(new Set(rooms.map(normalizeRoom).filter(Boolean)));
    if (!normalized.includes(merged.room)) normalized.unshift(merged.room);
    return { ...merged, rooms: normalized };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await setKey('settings', JSON.stringify(settings));
}
