/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { OutboxItem, StoredMessage } from './db';
import type { Member } from './sekai/presence';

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
  /** 自己的 user.id（直连 session 帧才有；中继模式为空串），判 v2 Mention 用 */
  identityId: string;
  /** 当前房间的在线成员（服务端按 joined/quit/profile 逐个推，我们自己维护） */
  members: Member[];
  /** 限流冷却的截止时刻（ms 时间戳，0=无冷却）；待发送横幅靠它显示冷却状态 */
  cooldownUntil: number;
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
  identityId: '',
  members: [],
  cooldownUntil: 0,
};

type Listener = () => void;

function contentKey(message: StoredMessage): string {
  return `${message.room}|${message.ts}|${message.sender}|${message.body}`;
}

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

  /**
   * 合并当前房间的消息，保持时间升序。
   * 去重按（ts, sender, body）——同一台上游重复回放、或两台指向同一上游的中继
   * 各自回放同一条消息时，只留一条；seq 只在单台上游内部可比，不能跨上游用。
   */
  mergeMessages(incoming: StoredMessage[]): void {
    if (!incoming.length) return;
    // store 只放当前房间的消息：loadRoom 是异步的，切房后迟到的结果必须丢掉，
    // 否则两个房间的消息会串在一起
    const activeRoom = this.state.activeRoom;
    const byContent = new Map<string, StoredMessage>();
    for (const message of this.state.messages) byContent.set(contentKey(message), message);
    for (const message of incoming) {
      if (activeRoom && message.room !== activeRoom) continue;
      const key = contentKey(message);
      const existing = byContent.get(key);
      // 自己发的消息被上游历史回放时 self 会变回 false，别把「我发的」标记弄丢
      byContent.set(key, existing?.self ? { ...message, self: true } : message);
    }
    const messages = [...byContent.values()].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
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
