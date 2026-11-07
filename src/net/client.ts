/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 两种连法的统一入口。界面只认这一层，不关心底下是直连官方后端还是自建中继。
 *
 *   direct —— 手机直接连 chat.nightcord.de5.net（upstream-ws.ts）
 *   relay  —— 连 Shadow 中继，由中继代表一个账号去连上游（relay-ws.ts）
 *
 * 两者的本地库都是同一张表，靠 messages.source 分区：换连法不会覆盖旧记录。
 */

import type { Settings } from '../config';
import { relayClient } from './relay-ws';
import { upstreamClient } from './upstream-ws';

export type ChatClient = {
  connect(settings: Settings): void;
  disconnect(): void;
  switchRoom(room: string): Promise<void>;
  addRoom(room: string): Promise<void>;
  send(body: string): Promise<void>;
  markRoomRead(room: string): Promise<void>;
};

class ClientRouter implements ChatClient {
  private active: ChatClient | null = null;

  connect(settings: Settings): void {
    const next: ChatClient = settings.mode === 'relay' ? relayClient : upstreamClient;
    if (this.active && this.active !== next) this.active.disconnect();
    this.active = next;
    next.connect(settings);
  }

  disconnect(): void {
    this.active?.disconnect();
    this.active = null;
  }

  switchRoom(room: string): Promise<void> {
    return this.active ? this.active.switchRoom(room) : Promise.resolve();
  }

  addRoom(room: string): Promise<void> {
    return this.active ? this.active.addRoom(room) : Promise.resolve();
  }

  send(body: string): Promise<void> {
    return this.active ? this.active.send(body) : Promise.resolve();
  }

  markRoomRead(room: string): Promise<void> {
    return this.active ? this.active.markRoomRead(room) : Promise.resolve();
  }
}

export const chatClient = new ClientRouter();
