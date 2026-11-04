/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Settings } from '../config';
import { parseAuth } from '../config';

export type RelayFrame = {
  op: string;
  [key: string]: unknown;
};

/** 中继下发的原始消息形状（没有 self/cmsgId，那是 msg 帧独有的）。 */
export type WireMessage = {
  seq: number;
  ts: number;
  sender: string;
  body: string;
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

/** GET /v1/rooms/:room/messages（冷启动回填用；热重连走 sub 的 since）。 */
export async function fetchHistory(
  settings: Settings,
  room: string,
  since: number,
  limit = 200,
): Promise<WireMessage[]> {
  const origin = settings.relayUrl.replace(/^ws/, 'http').replace(/\/v1\/ws$/, '');
  const response = await fetch(
    `${origin}/v1/rooms/${encodeURIComponent(room)}/messages?since=${since}&limit=${limit}`,
    { headers: { authorization: `Bearer ${settings.auth}` } },
  );
  if (!response.ok) throw new Error(`history failed: HTTP ${response.status}`);
  const payload = (await response.json()) as { messages: WireMessage[] };
  return payload.messages;
}
