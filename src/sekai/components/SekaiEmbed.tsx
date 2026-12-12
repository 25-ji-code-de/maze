/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 的 Embed：链接卡。左侧 accent 竖条 + 站点名 + 标题 + 截断的 URL + 描述。
 * desc.color 只有在能过 hex 校验时才用来染竖条（上游 :1183-1204 也是先校验再套）。
 */

import { Image } from 'expo-image';
import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, rgb, space, text, useStyles } from '../../ui/theme';
import { resolveResource } from '../resolve';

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
  const styles = useStyles(createStyles);
  const url = payload.trim();
  const domain = desc.domain || hostOf(url);
  const title = desc.title || url;
  // 规范 §4.6 的 thumb：缩略图是 UUID 或 URL，两种情况都走资源解析。
  // 加载失败就把整块藏起来，别在卡片里留一个破图——
  // 缩略图是加分项，不该让链接卡变难看。
  const thumb = desc.thumb ? resolveResource(desc.thumb, 'image') : '';
  const [thumbBroken, setThumbBroken] = useState(false);

  return (
    <Pressable
      style={styles.card}
      onPress={() => {
        if (/^https?:\/\//i.test(url)) void Linking.openURL(url).catch(() => undefined);
      }}
    >
      <View style={[styles.accent, { backgroundColor: accentColor(desc.color) }]} />
      {thumb && !thumbBroken ? (
        <Image
          source={thumb}
          style={styles.thumb}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={thumb}
          onError={() => setThumbBroken(true)}
        />
      ) : null}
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

function createStyles() {
  return StyleSheet.create({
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
  thumb: { width: 72, height: 72, backgroundColor: rgb(color.surfaceSunken) },
  content: { flexShrink: 1, paddingHorizontal: space.lg, paddingVertical: space.md, gap: 2 },
  site: { color: rgb(color.fgMuted), fontSize: text.label },
  title: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
  url: { color: rgb(color.fgSubtle), fontSize: text.label },
  desc: { color: rgb(color.fgMuted), fontSize: text.sm, marginTop: space.xxs },
  arrow: { color: rgb(color.fgMuted), fontSize: text.lg, paddingHorizontal: space.md, alignSelf: 'center' },
});
}
