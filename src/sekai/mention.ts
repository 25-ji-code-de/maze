/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 「这条消息在 @ 我吗」。语义与上游 mention-service.js 对齐（上游已把 @ 统一成
 * SEKAI v2 Mention token，渲染器只认 token 形态的 at）：
 *
 *   - v2 Mention token：type=all → 算；type=user → payload 是自己的 id，
 *     没有 id（中继模式拿不到）时退回 display 等于自己昵称；type=ai → 不算
 *   - 纯文本里的 @昵称 仍算（老消息只有纯文本形态）：按词边界匹配，
 *     代码块和 URL 里的 @ 不算，与上游 containsText 同语义
 */

import { tokenize } from './tokenize.ts';

/**
 * @param body 消息正文（可能含 SEKAI token）
 * @param name 自己的昵称（直连/中继的连接帧里拿）
 * @param id 自己的 user.id（直连的 session 帧里有；中继没有，传空串）
 */
export function isMentioned(body: string, name: string, id = ''): boolean {
  if (!body) return false;
  const me = (name || '').trim();
  const myId = (id || '').trim();

  for (const token of tokenize(body)) {
    if (token.type !== 'sekai' || token.sekaiType !== 'mention') continue;
    const type = (token.desc.type || 'user').toLowerCase();
    if (type === 'ai') continue;
    if (type === 'all') return true;
    if (myId) {
      // 直连模式：有确切的 id，就只认 id（改名、重名都不误判）
      if (token.payload === myId) return true;
      continue;
    }
    // 中继模式没有自己的 id：只能靠 display/payload 与昵称兜底
    if (me && (token.desc.display || token.payload || '').trim().toLowerCase() === me.toLowerCase()) {
      return true;
    }
  }

  if (!me) return false;
  // 与上游 isMentioned 同语义：只对纯文本 token 做 containsText——
  // token 描述字段（比如图片 alt）里的 @ 不是 @ 人
  return tokenize(body).some(
    (token) =>
      token.type === 'text' &&
      (containsText(token.content, 'everyone') || containsText(token.content, me)),
  );
}

/** 代码块 / 行内代码 / URL 里的 @ 不算叫人（照抄上游 replaceText 的切分）。 */
const CODE_OR_URL = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/[^\s<>]+)/g;

/**
 * 纯文本里是否出现 `@名字`。要求 @ 前面是行首或标点/空白（a@b 的邮箱形态不算），
 * 名字后面不能紧跟字母数字（@nick 不算 @nickname），大小写不敏感。
 */
export function containsText(text: string, name: string): boolean {
  const trimmed = (name || '').trim();
  if (!trimmed) return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|[\\s\\p{P}\\p{S}])@${escaped}(?![\\p{L}\\p{N}_-])`, 'giu');
  return text
    .split(CODE_OR_URL)
    .some((part, index) => index % 2 === 0 && part.match(pattern) !== null);
}
