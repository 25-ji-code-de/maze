/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * DM 的 UI 状态（与房间 chatStore 分开：两套协议正交，别搅在一起）。
 * 消息正文按会话缓存；持久化在 manager 落库，这里只管当前会话视图。
 */

import type { DmConversation, DmMessage, DmMode } from './types';
import { sortConversations, totalUnread } from './types';

export type DmViewState = {
  /** 服务端 DM_MODE；off = 入口隐藏 */
  mode: DmMode;
  /** 账号事件 WS 是否已 ready */
  ready: boolean;
  /** 连接/同步状态文案（空串 = 正常） */
  status: string;
  /** 会话列表（已按 updatedAt 排序） */
  conversations: DmConversation[];
  /** 当前打开的会话 id；空串 = 停在列表 */
  activeId: string;
  /** 当前会话的消息（seq 升序） */
  messages: DmMessage[];
  /** 当前会话是否还有更早历史 */
  moreBefore: boolean;
  /** 正在拉历史 */
  loadingHistory: boolean;
  /** 发送中的 clientMessageId 集合（UI 转圈） */
  sending: string[];
  /** 最近一次操作错误 */
  error: string;
};

const initialState: DmViewState = {
  mode: 'off',
  ready: false,
  status: '',
  conversations: [],
  activeId: '',
  messages: [],
  moreBefore: false,
  loadingHistory: false,
  sending: [],
  error: '',
};

type Listener = () => void;

class DmStore {
  private state: DmViewState = initialState;
  private listeners = new Set<Listener>();

  getState = (): DmViewState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<DmViewState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** 写入会话列表（内部负责排序）。 */
  setConversations(list: DmConversation[]): void {
    this.set({ conversations: sortConversations(list) });
  }

  upsertConversation(conversation: DmConversation): void {
    const index = this.state.conversations.findIndex((item) => item.id === conversation.id);
    const next = [...this.state.conversations];
    if (index === -1) next.push(conversation);
    else next[index] = conversation;
    this.setConversations(next);
  }

  totalUnread(): number {
    return totalUnread(this.state.conversations);
  }

  reset(): void {
    this.set({ ...initialState });
  }
}

export const dmStore = new DmStore();
