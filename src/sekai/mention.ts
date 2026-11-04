/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 「这条消息在 @ 我吗」。
 *
 * 线上绝大多数 @ 是纯文本：网页端的自动补全就是往输入框里插 "@名字"
 * （ui-autocomplete.js completeMention），网页端的判断也只是
 * `text.includes('@' + myName)`（ui-manager.js isMentioned）。
 *
 * 这里多认一种：SEKAI v2 的 Mention token —— type=all 是 @everyone，
 * type=ai 指的是机器人，都不该算作 @ 我。
 */

import { tokenize } from './tokenize.ts';

/**
 * @param body 消息正文（可能含 SEKAI token）
 * @param name 自己的昵称（中继身份）
 */
export function isMentioned(body: string, name: string): boolean {
  const me = (name || '').trim();
  if (!body || !me) return false;
  const target = me.toLowerCase();

  for (const token of tokenize(body)) {
    if (token.type !== 'sekai' || token.sekaiType !== 'mention') continue;
    const type = (token.desc.type || 'user').toLowerCase();
    if (type === 'ai') continue;
    if (type === 'all') return true;
    const mentioned = (token.desc.display || token.payload || '').toLowerCase();
    if (mentioned === target) return true;
  }

  // 与网页端同语义：正文里出现 "@昵称" 就算被叫到
  return plainText(body).includes(`@${target}`);
}

/**
 * 摘掉 SEKAI token 只留可见文本。
 * 不能直接对原文做 includes：token 的描述字段（比如图片的 alt）
 * 里也可能出现 "@昵称"，那不是 @ 人。
 */
function plainText(body: string): string {
  return tokenize(body)
    .map((token) => (token.type === 'text' ? token.content : ' '))
    .join('')
    .toLowerCase();
}
