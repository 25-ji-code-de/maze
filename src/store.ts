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
  room: string;
  messages: StoredMessage[];
  pending: OutboxItem[];
  upstream: UpstreamState;
};

const initialState: ChatState = {
  status: 'idle',
  detail: '',
  room: '',
  messages: [],
  pending: [],
  upstream: 'unknown',
};

type Listener = () => void;

/**
 * 极简外部 store：只用 useStateExternalStore 需要的两个函数，
 * 不引入状态管理库。
 */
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

  /** 按 seq 去重合并，保持升序。 */
  mergeMessages(incoming: StoredMessage[]): void {
    if (!incoming.length) return;
    const bySeq = new Map<number, StoredMessage>();
    for (const message of this.state.messages) bySeq.set(message.seq, message);
    for (const message of incoming) bySeq.set(message.seq, message);
    const messages = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    this.set({ messages: messages.slice(-500) });
  }

  reset(): void {
    this.set({ ...initialState });
  }
}

export const chatStore = new ChatStore();
