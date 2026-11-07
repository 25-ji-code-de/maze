/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 最小渲染层：只覆盖「能看懂在说什么」所需的子集。
 * 网页端 renderSekaiTokenV2 依赖 DOM，不能移植；这里用 RN 组件重写。
 */

import { useMemo } from 'react';
import { type StyleProp, StyleSheet, Text, type TextStyle } from 'react-native';
import { color, font, rgb } from '../ui/theme';
import { type SekaiToken, type Token, tokenize } from './tokenize';

const INLINE_PATTERN = /(\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~|`[^`]+`)/g;

const PLACEHOLDER: Record<string, string> = {
  image: '[图片]',
  img: '[图片]',
  files: '[文件]',
  file: '[文件]',
  stamp: '[贴纸]',
  sticker: '[贴纸]',
  audio: '[音频]',
  music: '[音频]',
  embed: '[链接]',
  link: '[链接]',
  reply: '↩ ',
  re: '↩ ',
  signal: '',
};

function renderInline(text: string, prefix: string) {
  return text.split(INLINE_PATTERN).map((part, index) => {
    const key = `${prefix}-${index}`;
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <Text key={key} style={styles.bold}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('~~') && part.endsWith('~~')) {
      return (
        <Text key={key} style={styles.strike}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <Text key={key} style={styles.code}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return (
        <Text key={key} style={styles.italic}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    return <Text key={key}>{part}</Text>;
  });
}

function renderToken(token: Token, index: number) {
  if (token.type === 'text') return renderInline(token.content, `text-${index}`);
  const sekai = token as SekaiToken;
  const placeholder = PLACEHOLDER[sekai.sekaiType];

  if (placeholder !== undefined) {
    if (!placeholder) return null;
    return (
      <Text key={`tok-${index}`} style={styles.muted}>
        {placeholder}
      </Text>
    );
  }
  if (sekai.sekaiType === 'mention') {
    return (
      <Text key={`tok-${index}`} style={styles.mention}>
        {sekai.desc.display || sekai.payload}
      </Text>
    );
  }
  if (sekai.sekaiType === 'code') {
    return (
      <Text key={`tok-${index}`} style={styles.code}>
        {sekai.payload}
      </Text>
    );
  }
  if (sekai.sekaiType === 'format' || sekai.sekaiType === 'color' || sekai.sekaiType === 'truecolor') {
    return renderInline(sekai.payload, `fmt-${index}`);
  }
  // 未知类型 / X-* 按规范 §10.2 原样显示
  return <Text key={`tok-${index}`}>{sekai.raw}</Text>;
}

export function SekaiText({ body, style }: { body: string; style?: StyleProp<TextStyle> }) {
  const tokens = useMemo(() => tokenize(body), [body]);
  return <Text style={style}>{tokens.map(renderToken)}</Text>;
}

const styles = StyleSheet.create({
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  code: { fontFamily: font.mono },
  muted: { color: rgb(color.fgMuted) },
  mention: { color: rgb(color.accent), fontWeight: '600' },
});
