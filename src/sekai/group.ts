/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 消息正文的分组规则。RN 不能把 <View> 塞进 <Text>，所以渲染前要先把 token
 * 序列切成「行内片段」和「块级元素」；这里只有纯函数，不碰 React，
 * 于是能在 node --test 里直接覆盖。
 */

import { type Sticker, type StickerIndex, resolveBracket } from './stickers.ts';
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

export type Group =
  | { kind: 'inline'; tokens: Token[] }
  | { kind: 'block'; token: SekaiToken }
  | { kind: 'sticker'; sticker: Sticker };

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

const BRACKET = /\[([^\]]+)\]/g;

/**
 * 把 token 序列切成可渲染的组，并把文本里的 `[分类_中文名]` 提升成**块级**贴纸。
 *
 * 为什么不放在行内：RN 的 `<Text>` 里塞图片（inline view）在 Fabric 上不参与文字
 * 排版，图会浮在文字上面把整段压花（真机截图确认过）。所以贴纸一律独占一行，
 * 夹在文字中间时用中等尺寸，整条只有一个贴纸时由调用方放大显示。
 */
export function buildGroups(tokens: Token[], index: StickerIndex): Group[] {
  const groups: Group[] = [];
  let run: Token[] = [];

  const flush = () => {
    if (run.length) groups.push({ kind: 'inline', tokens: run });
    run = [];
  };

  /** 文本段按方括号切开；能解析成贴纸的单独成块，其余继续攒行内。 */
  const pushText = (value: string) => {
    if (!value) return;
    if (!index.all.length || !value.includes('[')) {
      run.push({ type: 'text', content: value });
      return;
    }
    let cursor = 0;
    BRACKET.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = BRACKET.exec(value)) !== null) {
      const sticker = resolveBracket(match[1], index);
      if (!sticker) continue;
      if (match.index > cursor) run.push({ type: 'text', content: value.slice(cursor, match.index) });
      flush();
      groups.push({ kind: 'sticker', sticker });
      cursor = match.index + match[0].length;
    }
    if (cursor < value.length) run.push({ type: 'text', content: value.slice(cursor) });
    else if (cursor === 0) run.push({ type: 'text', content: value });
  };

  for (const token of tokens) {
    if (token.type === 'text') {
      pushText(token.content);
      continue;
    }
    if (isBlockType(token.sekaiType)) {
      flush();
      groups.push({ kind: 'block', token });
      continue;
    }
    run.push(token);
  }
  flush();
  return groups;
}
