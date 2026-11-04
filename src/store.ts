/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { OutboxItem, StoredMessage } from './db';

export type Status = 'idle' | 'connecting' | 'online' | 'offline' | 'auth_failed';
export type UpstreamState = 'up' | 'down' | 'unknown';

export type ChatState = {
  status: Status;
  detail: string;
  upstream: UpstreamState;
  /** 已订阅的房间，顺序即展示顺序 */
  rooms: string[];
  /** 当前打开的房间；空串表示停在房间列表 */
  activeRoom: string;
  /** 仅保存当前房间的消息；其它房间在打开时从 SQLite 读 */
  messages: StoredMessage[];
  pending: OutboxItem[];
  /** room -> 未读条数 */
  unread: Record<string, number>;
  /** room -> 未读里 @ 我的条数 */
  mentions: Record<string, number>;
  /** 中继身份（= 上游昵称），判断 @ 用 */
  identity: string;
};

const initialState: ChatState = {
  status: 'idle',
  detail: '',
  upstream: 'unknown',
  rooms: [],
  activeRoom: '',
  messages: [],
  pending: [],
  unread: {},
  mentions: {},
  identity: '',
};

type Listener = () => void;

class ChatStore {
  private state: ChatState = initialState;
  private listeners = new Set<Listener>();

  getState = (): ChatState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<ChatState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** 按 seq 去重合并当前房间的消息，保持升序。 */
  mergeMessages(incoming: StoredMessage[]): void {
    if (!incoming.length) return;
    const bySeq = new Map<number, StoredMessage>();
    for (const message of this.state.messages) bySeq.set(message.seq, message);
    for (const message of incoming) bySeq.set(message.seq, message);
    const messages = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    this.set({ messages: messages.slice(-500) });
  }

  setUnread(room: string, count: number): void {
    const unread = { ...this.state.unread };
    if (count > 0) unread[room] = count;
    else delete unread[room];
    this.set({ unread });
  }

  setMentions(room: string, count: number): void {
    const mentions = { ...this.state.mentions };
    if (count > 0) mentions[room] = count;
    else delete mentions[room];
    this.set({ mentions });
  }

  reset(): void {
    this.set({ ...initialState });
  }
}

export const chatStore = new ChatStore();
