/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 在线列表。协议侧只有三种帧（backend/src/chat.ts:23）：
 *
 *   {joined: name, user}         有人进来（或我刚连上时，服务端把现有成员逐个发一遍）
 *   {quit: name, userId}         有人走了
 *   {type: 'profile', user}      某个人的资料变了（改昵称/换头像/换证）
 *
 * 关键点：**服务端从不主动给一份完整名单**，它只是在连接建立时把在场成员逐个当作
 * `joined` 推一遍。所以「名单」= 我们按这些帧自己维护的集合，断线重连就得重来一遍。
 *
 * 纯函数，便于单测；顺序是加入顺序（与上游 roster 一致，不排序）。
 */

export type WireUser = {
  id?: string;
  displayName?: string;
  username?: string;
  authenticated?: boolean;
  avatarUrl?: string | null;
  bio?: string;
};

export type Member = {
  id: string;
  name: string;
  /** 是否用 SEKAI Pass 登录（上游会给这种成员挂一个徽章） */
  authenticated: boolean;
  avatarUrl: string | null;
};

export type PresenceFrame =
  | { kind: 'joined'; user: WireUser }
  | { kind: 'quit'; userId: string; name?: string }
  | { kind: 'profile'; user: WireUser };

function toMember(user: WireUser, fallbackName = ''): Member | null {
  const id = typeof user.id === 'string' ? user.id : '';
  if (!id) return null;
  return {
    id,
    name: (user.displayName || fallbackName || id).trim(),
    authenticated: !!user.authenticated,
    avatarUrl: user.avatarUrl ?? null,
  };
}

/**
 * 按一帧更新名单。返回**新数组**（不改原对象，方便 React 比较）。
 */
export function applyPresence(members: Member[], frame: PresenceFrame): Member[] {
  if (frame.kind === 'quit') {
    const next = members.filter((member) => member.id !== frame.userId);
    return next.length === members.length ? members : next;
  }

  const incoming = toMember(frame.user, frame.kind === 'joined' ? '' : '');
  if (!incoming) return members;

  const index = members.findIndex((member) => member.id === incoming.id);
  if (index === -1) {
    // 只有在真正「进来」时才追加；profile 帧若指向一个我们没见过的人，也按进来处理
    return [...members, incoming];
  }

  const previous = members[index];
  if (
    previous.name === incoming.name &&
    previous.authenticated === incoming.authenticated &&
    previous.avatarUrl === incoming.avatarUrl
  ) {
    return members; // 没变化就别触发渲染
  }
  const next = [...members];
  next[index] = incoming;
  return next;
}

/** 从一帧里认出是不是 presence，并转成结构化结果。 */
export function readPresence(frame: Record<string, unknown>): PresenceFrame | null {
  if (frame.type === 'profile' && frame.user && typeof frame.user === 'object') {
    return { kind: 'profile', user: frame.user as WireUser };
  }
  if (typeof frame.joined === 'string') {
    return { kind: 'joined', user: (frame.user ?? {}) as WireUser };
  }
  if (typeof frame.quit === 'string') {
    const userId = typeof frame.userId === 'string' ? frame.userId : '';
    if (!userId) return null;
    return { kind: 'quit', userId, name: frame.quit };
  }
  return null;
}
