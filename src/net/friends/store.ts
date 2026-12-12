/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 好友的 UI 状态。与私信分开：好友没有 WS/推送，只有「打开或回到前台时拉一次」。
 */

import type { FriendPerson } from './types';
import { sortPeople } from './types';

export type FriendsViewState = {
  /** 至少成功拉过一次列表 */
  ready: boolean;
  /** 状态行（空串 = 正常） */
  status: string;
  /** 全部关系（friends / outgoing / incoming），已排序 */
  people: FriendPerson[];
  /** 搜索结果 */
  results: FriendPerson[];
  searching: boolean;
  /** 搜索没结果时的提示（与网络错误分开） */
  searchNote: string;
  /** 正在执行的 peerId（按钮转圈/禁用） */
  pending: string[];
  error: string;
};

const initialState: FriendsViewState = {
  ready: false,
  status: '',
  people: [],
  results: [],
  searching: false,
  searchNote: '',
  pending: [],
  error: '',
};

type Listener = () => void;

class FriendsStore {
  private state: FriendsViewState = initialState;
  private listeners = new Set<Listener>();

  getState = (): FriendsViewState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<FriendsViewState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  setPeople(people: FriendPerson[]): void {
    this.set({ people: sortPeople(people) });
  }

  setResults(results: FriendPerson[]): void {
    this.set({ results: sortPeople(results) });
  }

  reset(): void {
    this.set({ ...initialState });
  }
}

export const friendsStore = new FriendsStore();
