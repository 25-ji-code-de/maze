/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 的 Code：可选的语言/文件名头部，collapse=true 时先收起，点开再看全文。
 * 上游用 <div class="sekai-code-wrapper"> 那一套，这里换成 View + 等宽 Text。
 */

import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { color, font, radius, rgb, space, text } from '../../ui/theme';
import { descBool } from '../resolve';

/** 收起时给几行的高度，与上游 collapsed 的观感一致。 */
const COLLAPSED_HEIGHT = 96;

export function SekaiCode({
  payload,
  desc,
}: {
  payload: string;
  desc: Record<string, string>;
}) {
  const lang = desc.lang || 'plain';
  const name = desc.name || '';
  const collapsible = descBool(desc, 'collapse');
  const [expanded, setExpanded] = useState(!collapsible);

  const showHeader = Boolean(name) || (lang !== '' && lang !== 'plain') || collapsible;

  return (
    <View style={styles.wrapper}>
      {showHeader ? (
        <View style={styles.header}>
          {name ? <Text style={styles.name}>{name}</Text> : null}
          {lang !== 'plain' ? <Text style={styles.lang}>{lang}</Text> : null}
          {collapsible ? (
            <Pressable onPress={() => setExpanded((previous) => !previous)} hitSlop={8}>
              <Text style={styles.toggle}>{expanded ? '收起' : '展开'}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.codeScroll}
      >
        <ScrollView
          style={!expanded ? styles.collapsed : undefined}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.code} selectable>
            {payload}
          </Text>
        </ScrollView>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignSelf: 'stretch',
    maxWidth: 400,
    marginVertical: space.sm,
    backgroundColor: rgb(color.surfaceSunken),
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: rgb(color.line, 0.08),
  },
  name: { flexShrink: 1, color: rgb(color.fg), fontSize: text.label },
  lang: {
    color: rgb(color.fgSubtle),
    fontSize: text.micro,
    letterSpacing: 1,
    textTransform: 'uppercase',
    fontFamily: font.mono,
  },
  toggle: { color: rgb(color.accent), fontSize: text.label, marginLeft: 'auto' },
  codeScroll: { paddingHorizontal: space.lg, paddingVertical: space.md },
  collapsed: { maxHeight: COLLAPSED_HEIGHT },
  code: { color: rgb(color.fg), fontSize: text.sm, fontFamily: font.mono, lineHeight: 18 },
});
