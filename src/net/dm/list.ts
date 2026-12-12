/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 私信列表的视图模型（对齐上游 js/ui/direct-messages.js）。
 *
 * 上游列表第二行不是「最后一条消息」，而是由会话状态推导出的一句话：
 * 已隐藏 / 等待对方接受 / 收到私信请求 / 请求已拒绝 / 已拒收对方的新消息 / @用户名 / 私信。
 * 服务端也不下发最后一条消息正文（backend/src/dm/protocol.ts 的 Snapshot 没有该字段）。
 */

import type { DmConversation } from './types';

export type DmFilter = 'all' | 'requests' | 'hidden';

/** 收到但还没被我处理过的请求（pending / 我的身份被拒）。 */
export function isReceived(conversation: DmConversation, myId: string): boolean {
  return (
    conversation.initiator !== null &&
    conversation.initiator !== myId &&
    (conversation.state === 'pending' || conversation.state === 'rejected')
  );
}

/** 列表第二行文案。 */
export function dmDetail(conversation: DmConversation, myId: string): string {
  if (conversation.hidden) return '已隐藏 · 消息仍会保存';
  if (conversation.state === 'pending') {
    return conversation.initiator === myId ? '等待对方接受' : '收到私信请求';
  }
  if (conversation.state === 'rejected') {
    return conversation.initiator === myId ? '请求已拒绝' : '你拒绝了此请求';
  }
  if (conversation.refuseIncoming) return '已拒收对方的新消息';
  return conversation.peer.username ? `@${conversation.peer.username}` : '私信';
}

/**
 * 三过滤器，与上游一致：
 *   all      —— 排除隐藏会话，也排除「收到的请求」（它们只在请求里出现）
 *   requests —— 只放收到的请求
 *   hidden   —— 只放隐藏会话
 */
export function filterConversations(
  list: DmConversation[],
  filter: DmFilter,
  myId: string,
): DmConversation[] {
  if (filter === 'hidden') return list.filter((item) => item.hidden);
  if (filter === 'requests') return list.filter((item) => isReceived(item, myId));
  return list.filter((item) => !item.hidden && !isReceived(item, myId));
}

/** 未处理的请求数（列表顶部横幅用）。 */
export function pendingRequestCount(list: DmConversation[], myId: string): number {
  return list.filter(
    (item) => !item.hidden && item.state === 'pending' && isReceived(item, myId),
  ).length;
}
