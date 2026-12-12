/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 上游私信协议的客户端类型（docs/DIRECT_MESSAGES.md + backend/src/dm/*）。
 * 与房间链路正交：读写全走 REST /api/dm/*，事件走每账号一条 WS。
 */

/** 会话状态机：首条消息 = pending 请求，接收方 accept/reject。 */
export type DmRequestState = 'none' | 'pending' | 'accepted' | 'rejected';

/** 服务端 Snapshot（DirectRoom.snapshot）+ 收件箱视图字段（UserInbox.view）。 */
export type DmConversation = {
  id: string;
  ownerId: string;
  peer: DmPeer;
  version: number;
  state: DmRequestState;
  initiator: string | null;
  refuseIncoming: boolean;
  lastSeq: number;
  incoming: number;
  updatedAt: number;
  lastSenderId: string | null;
  /** 个人偏好（跨设备同步） */
  hidden: boolean;
  readSeq: number;
  readIncoming: number;
  /** hidden 时恒 0；否则 max(0, incoming - readIncoming) */
  unread: number;
  /** 账号收件箱 revision（列表合并用；房间 version 是另一只时钟） */
  _revision?: number;
};

export type DmPeer = {
  id: string;
  displayName: string;
  username?: string;
  avatarUrl?: string | null;
  authenticated?: boolean;
  bio?: string;
};

export type DmMessage = {
  seq: number;
  senderId: string;
  clientMessageId: string;
  timestamp: number;
  kind: 'text' | 'sticker';
  text: string;
  replyTo?: number;
};

/** POST /conversations 的响应 */
export type DmCreateResult = {
  conversation: DmConversation;
  revision: number;
};

/** GET /conversations 分页 */
export type DmListPage = {
  conversations: DmConversation[];
  next: string | null;
  revision: number;
};

/** GET/POST messages 相关 */
export type DmHistoryPage = {
  conversation: DmConversation;
  messages: DmMessage[];
  more?: boolean;
  message?: DmMessage;
  revision?: number;
};

export type DmMode = 'on' | 'read-only' | 'off';

/** 事件 WS 首帧 */
export type DmReadyFrame = {
  type: 'dm:ready';
  user: { id: string };
  expiresAt: number;
  revision: number;
  mode: DmMode;
};

/** 事件 WS 推送：仅元数据，正文走 HTTP 分页 */
export type DmChangedFrame = {
  type: 'dm:changed';
  id: string;
  revision: number;
  silent?: boolean;
  conversation?: DmConversation;
};

export type DmErrorFrame = {
  type: 'dm:error';
  code: string;
};

/** 与上游 DirectMessageManager.error 对齐的错误文案 */
const DM_ERROR_LABELS: Record<string, string> = {
  login_required: '登录已失效，请重新登录 SEKAI Pass。',
  dm_disabled: '私信暂未开放。',
  dm_read_only: '私信暂时只读，请稍后再试。',
  recipient_refused: '对方已拒收，消息未发送。',
  request_pending: '私信请求尚未接受，暂时不能继续发送。',
  request_rejected: '对方已拒绝此私信请求。',
  request_not_yours: '只有接收方可以处理私信请求。',
  invalid_message: '消息不能为空或超过 256 字符。',
  rate_limited: '操作太快了，请稍后重试。',
  request_rate_limited: '本时段发起的新私信过多，请稍后再试。',
  peer_unavailable: '暂时无法核实这个账号，请从聊天室成员资料重新发起。',
  conversation_full: '这段会话的存储空间已满，暂时无法发送。',
  message_id_conflict: '发送记录冲突，请刷新后确认历史。',
  not_found: '无法访问这段私信。',
  auth_unavailable: '登录服务暂时不可用，请稍后重试。',
  stale_session: '登录状态已改变。',
  dm_unavailable: '私信服务暂时不可用，请重试。',
  same_account: '不能给自己发私信。',
  invalid_room: '来源房间无效。',
  invalid_sequence: '已读进度无效。',
  invalid_reply: '引用的消息不存在。',
  request_already_accepted: '私信请求已被接受。',
  method_not_allowed: '不支持的操作。',
};

export function dmErrorMessage(code: string | undefined | null): string {
  if (!code) return '操作未完成，请检查网络后重试。';
  return DM_ERROR_LABELS[code] || '操作未完成，请检查网络后重试。';
}

export class DmError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 0) {
    super(dmErrorMessage(code));
    this.name = 'DmError';
    this.code = code;
    this.status = status;
  }
}

/**
 * 合并会话快照：房间 version 与账号 revision 是两只独立时钟
 * （对齐上游 DirectMessageManager.put）。
 */
export function mergeConversation(
  previous: DmConversation | undefined,
  incoming: DmConversation,
  revision = 0,
): DmConversation {
  if (previous && revision && revision < (previous._revision || 0)) return previous;
  const metadata = previous && previous.version > incoming.version ? previous : incoming;
  const personal = revision || !previous ? incoming : previous;
  const next: DmConversation = {
    ...previous,
    ...metadata,
    hidden: personal.hidden ?? previous?.hidden ?? false,
    readSeq: Math.max(previous?.readSeq || 0, personal.readSeq || 0),
    readIncoming: Math.max(previous?.readIncoming || 0, personal.readIncoming || 0),
    _revision: revision || previous?._revision || 0,
  };
  next.unread = next.hidden ? 0 : Math.max(0, next.incoming - next.readIncoming);
  return next;
}

/** 会话列表排序：updatedAt 降序（最近活跃在前）。 */
export function sortConversations(list: DmConversation[]): DmConversation[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
}

/** 未读合计（隐藏会话不计）。 */
export function totalUnread(list: DmConversation[]): number {
  return list.reduce((sum, item) => sum + (item.hidden ? 0 : item.unread || 0), 0);
}
