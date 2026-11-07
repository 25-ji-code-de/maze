/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 的 Embed：链接卡。左侧 accent 竖条 + 站点名 + 标题 + 截断的 URL + 描述。
 * desc.color 只有在能过 hex 校验时才用来染竖条（上游 :1183-1204 也是先校验再套）。
 */

import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, rgb, space, text } from '../../ui/theme';

const HEX = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function accentColor(raw: string | undefined): string {
  if (!raw) return rgb(color.accent);
  const hex = raw.startsWith('#') ? raw : `#${raw}`;
  return HEX.test(hex) ? hex : rgb(color.accent);
}

export function SekaiEmbed({
  payload,
  desc,
}: {
  payload: string;
  desc: Record<string, string>;
}) {
  const url = payload.trim();
  const domain = desc.domain || hostOf(url);
  const title = desc.title || url;

  return (
    <Pressable
      style={styles.card}
      onPress={() => {
        if (/^https?:\/\//i.test(url)) void Linking.openURL(url).catch(() => undefined);
      }}
    >
      <View style={[styles.accent, { backgroundColor: accentColor(desc.color) }]} />
      <View style={styles.content}>
        {domain ? <Text style={styles.site}>{domain}</Text> : null}
        <Text style={styles.title} numberOfLines={2}>
          {title}
        </Text>
        <Text style={styles.url} numberOfLines={1} ellipsizeMode="middle">
          {url}
        </Text>
        {desc.desc ? (
          <Text style={styles.desc} numberOfLines={4}>
            {desc.desc}
          </Text>
        ) : null}
      </View>
      <Text style={styles.arrow}>↗</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    maxWidth: 360,
    marginVertical: space.sm,
    backgroundColor: rgb(color.surfaceCard),
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  accent: { width: 4 },
  content: { flexShrink: 1, paddingHorizontal: space.lg, paddingVertical: space.md, gap: 2 },
  site: { color: rgb(color.fgMuted), fontSize: text.label },
  title: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
  url: { color: rgb(color.fgSubtle), fontSize: text.label },
  desc: { color: rgb(color.fgMuted), fontSize: text.sm, marginTop: space.xxs },
  arrow: { color: rgb(color.fgMuted), fontSize: text.lg, paddingHorizontal: space.md, alignSelf: 'center' },
});
