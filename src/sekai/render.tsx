/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 渲染层。网页端的 renderSekaiTokenV2 依赖 DOM，这里用 RN 组件重写；
 * 分词仍然共用 tokenize.ts（与网页端逐行等价、有差分测试）。
 *
 * 结构上的关键一点：RN 不能把 <View> 塞进 <Text>，所以一条消息要拆成
 * 「行内片段」和「块级元素」两类兄弟节点：
 *   行内：文字、mention、format/color/truecolor、行内剧透
 *   块级：图片、贴纸、文件、音频、链接卡、回复、代码块
 * 一路扫描 token，遇到块级就把手里攒的行内片段封成一个 <Text>。
 */

import { useMemo } from 'react';
import { type StyleProp, StyleSheet, Text, type TextStyle, View } from 'react-native';
import { color, font, rgb, space, text } from '../ui/theme';
import { SekaiImage } from './components/SekaiImage';
import { SekaiStamp } from './components/SekaiStamp';
import { groupTokens, isBlockType, singleStampIndex } from './group';
import { type SekaiToken, type Token, tokenize } from './tokenize';

const INLINE_PATTERN = /(\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~|`[^`]+`)/g;

/** 暂时只做占位、等 C7 补齐的类型。 */
const PLACEHOLDER: Record<string, string> = {
  audio: '[音频]',
  music: '[音频]',
  files: '[文件]',
  file: '[文件]',
  embed: '[链接]',
  link: '[链接]',
};

function renderInline(text_: string, prefix: string) {
  return text_.split(INLINE_PATTERN).map((part, index) => {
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

function renderInlineToken(token: Token, index: number) {
  if (token.type === 'text') return renderInline(token.content, `text-${index}`);
  const sekai = token as SekaiToken;

  if (sekai.sekaiType === 'mention') {
    const type = (sekai.desc.type || 'user').toLowerCase();
    const display = sekai.desc.display || sekai.payload || type;
    return (
      <Text key={`tok-${index}`} style={styles.mention}>
        {type === 'all' ? '@everyone' : `@${display}`}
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
  if (
    sekai.sekaiType === 'format' ||
    sekai.sekaiType === 'color' ||
    sekai.sekaiType === 'truecolor'
  ) {
    return <Text key={`tok-${index}`}>{renderInline(sekai.payload, `fmt-${index}`)}</Text>;
  }
  // 未知类型 / X-* 按规范 §10.2 原样显示
  return <Text key={`tok-${index}`}>{sekai.raw}</Text>;
}

function renderBlock(token: SekaiToken, index: number, single: boolean) {
  const key = `block-${index}`;

  if (token.sekaiType === 'image' || token.sekaiType === 'img') {
    // v1 的 alt 在 metadata[0] 里
    const desc = token.version === 1 ? { ...token.desc, alt: token.metadata[0] ?? '' } : token.desc;
    return <SekaiImage key={key} payload={token.payload} desc={desc} />;
  }
  if (token.sekaiType === 'stamp' || token.sekaiType === 'sticker') {
    return <SekaiStamp key={key} payload={token.payload} desc={token.desc} single={single} />;
  }

  const placeholder = PLACEHOLDER[token.sekaiType];
  if (placeholder) {
    return (
      <Text key={key} style={styles.placeholder}>
        {placeholder}
      </Text>
    );
  }
  return (
    <Text key={key} style={styles.placeholder}>
      {token.raw}
    </Text>
  );
}

/**
 * 一条消息的正文。`style` 只管文字（块级元素自己管外观）。
 */
export function SekaiBody({
  body,
  style,
}: {
  body: string;
  style?: StyleProp<TextStyle>;
}) {
  const tokens = useMemo(() => tokenize(body), [body]);
  const single = useMemo(() => singleStampIndex(tokens) !== null, [tokens]);
  const groups = useMemo(() => groupTokens(tokens), [tokens]);

  return (
    <View style={styles.container}>
      {groups.map((group, index) =>
        group.kind === 'inline' ? (
          <Text key={`g-${index}`} style={style}>
            {group.tokens.map(renderInlineToken)}
          </Text>
        ) : (
          renderBlock(group.token, index, single)
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flexShrink: 1 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  code: { fontFamily: font.mono },
  mention: { color: rgb(color.accent), fontWeight: '600' },
  placeholder: { color: rgb(color.fgMuted), fontSize: text.lg, marginVertical: space.xxs },
});
