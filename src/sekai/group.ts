/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 消息正文的分组规则。RN 不能把 <View> 塞进 <Text>，所以渲染前要先把 token
 * 序列切成「行内片段」和「块级元素」；这里只有纯函数，不碰 React，
 * 于是能在 node --test 里直接覆盖。
 */

import type { SekaiToken, Token } from './tokenize';

/** 这些类型必须独占一行，不能嵌在 <Text> 里。 */
const BLOCK_TYPES = new Set([
  'image',
  'img',
  'stamp',
  'sticker',
  'files',
  'file',
  'audio',
  'music',
  'embed',
  'link',
  'reply',
  're',
  'code',
]);

export function isBlockType(sekaiType: string): boolean {
  return BLOCK_TYPES.has(sekaiType);
}

export type Group = { kind: 'inline'; tokens: Token[] } | { kind: 'block'; token: SekaiToken };

/** 把 token 序列按「行内 / 块级」切段，块级独占一段。 */
export function groupTokens(tokens: Token[]): Group[] {
  const groups: Group[] = [];
  let run: Token[] = [];
  const flush = () => {
    if (run.length) groups.push({ kind: 'inline', tokens: run });
    run = [];
  };
  for (const token of tokens) {
    if (token.type === 'sekai' && isBlockType(token.sekaiType)) {
      flush();
      groups.push({ kind: 'block', token });
    } else {
      run.push(token);
    }
  }
  flush();
  return groups;
}

/**
 * 整条消息除空白外只有一个贴纸 → 上游会把它放大成「单贴纸」形态。
 * @returns 那个 token 的下标；不满足则 null
 */
export function singleStampIndex(tokens: Token[]): number | null {
  let found: number | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === 'text') {
      if (token.content.trim()) return null;
      continue;
    }
    if (token.sekaiType !== 'stamp' && token.sekaiType !== 'sticker') return null;
    if (found !== null) return null;
    found = index;
  }
  return found;
}
