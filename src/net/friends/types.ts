/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 上游社交（好友）协议的客户端类型与纯函数。
 * 权威实现：nightcord/backend/src/social.ts（表结构 backend/migrations/0002_friends.sql）。
 *
 * 服务端持久只有 pending / accepted / declined 三态，对外按 initiator 派生成四态；
 * declined 等同于「没有关系」，列表里也不出现。
 */

export type SocialProfile = {
  id: string;
  displayName: string;
  username?: string | null;
  avatarUrl?: string | null;
  authenticated?: boolean;
  bio?: string;
};

export type FriendState = 'none' | 'friends' | 'outgoing' | 'incoming';

export type FriendPerson = {
  profile: SocialProfile;
  state: FriendState;
  /** accept/decline/cancel/remove 的并发校验凭据（POST 时必须回传） */
  requestId: string | null;
};

export type FriendAction = 'request' | 'accept' | 'decline' | 'cancel' | 'remove';

/** 与上游 social.ts 的错误码对齐。 */
const FRIEND_ERRORS: Record<string, string> = {
  login_required: '登录已失效，请重新登录 SEKAI Pass。',
  auth_unavailable: '登录服务暂时不可用，请稍后重试。',
  same_account: '不能加自己为好友。',
  not_found: '找不到这个账号，可能对方还没登录过 Nightcord。',
  invalid_account: '账号格式不对。',
  invalid_query: '搜索内容为空或太长。',
  invalid_cursor: '列表游标无效，请刷新。',
  invalid_request: '这个操作已经失效，请刷新后重试。',
  friends_full: '你或对方的好友数量已满。',
  relationship_changed: '关系已经变化，请刷新后重试。',
  request_cooldown: '对方刚拒绝过，24 小时内不能再次请求。',
  rate_limited: '操作太快了，请稍后重试。',
  service_unavailable: '好友服务暂时不可用，请稍后重试。',
  method_not_allowed: '不支持的操作。',
};

export function friendErrorMessage(code: string | undefined | null): string {
  if (!code) return '操作未完成，请检查网络后重试。';
  return FRIEND_ERRORS[code] || '操作未完成，请检查网络后重试。';
}

export class SocialError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 0) {
    super(friendErrorMessage(code));
    this.name = 'SocialError';
    this.code = code;
    this.status = status;
  }
}

/** 状态排序权重：待处理在前，已接受其次，其余在后（同组按昵称）。 */
const STATE_WEIGHT: Record<FriendState, number> = { incoming: 0, outgoing: 1, friends: 2, none: 3 };

export function sortPeople(people: FriendPerson[]): FriendPerson[] {
  return [...people].sort((a, b) => {
    const byState = STATE_WEIGHT[a.state] - STATE_WEIGHT[b.state];
    if (byState) return byState;
    return (a.profile.displayName || a.profile.id).localeCompare(
      b.profile.displayName || b.profile.id,
      'zh-Hans-CN',
    );
  });
}

export function incomingCount(people: FriendPerson[]): number {
  return people.filter((person) => person.state === 'incoming').length;
}

export function friendCount(people: FriendPerson[]): number {
  return people.filter((person) => person.state === 'friends').length;
}

/**
 * 把一次关系变更写回列表：state 为 none（拒绝/删除）时移出列表。
 * 用于命令响应（服务端只回 state + requestId，不回资料）。
 */
export function applyRelation(
  people: FriendPerson[],
  peerId: string,
  state: FriendState,
  requestId: string | null,
): FriendPerson[] {
  const next = people.map((person) =>
    person.profile.id === peerId ? { ...person, state, requestId } : person,
  );
  return state === 'none' ? next.filter((person) => person.profile.id !== peerId) : next;
}
