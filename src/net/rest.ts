/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Settings } from '../config';

export type RelayFrame = {
  op: string;
  [key: string]: unknown;
};

export type MessagePayload = {
  room: string;
  seq: number;
  ts: number;
  sender: string;
  body: string;
  self: boolean;
  cmsgId?: string;
};

export type WireMessage = {
  seq: number;
  ts: number;
  sender: string;
  body: string;
};

function originOf(relayUrl: string): string {
  return relayUrl.replace(/^ws/, 'http').replace(/\/v1\/ws$/, '');
}

/** 让中继把这台设备订阅到某个房间（中继侧是幂等的）。 */
export async function subscribeRoom(settings: Settings, room: string): Promise<void> {
  const response = await fetch(`${originOf(settings.relayUrl)}/v1/rooms/${encodeURIComponent(room)}/subscribe`, {
    method: 'POST',
    headers: { authorization: `Bearer ${settings.auth}` },
  });
  if (!response.ok) throw new Error(`subscribe failed: HTTP ${response.status}`);
}
