/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 的 Stamp：库里的是编号（stamp0042），custom=true 的是自定义贴纸（UUID/URL）。
 * 取不到就退回 `[stamp0042]` 文本 —— 上游 renderStamp 的 onerror 也是这么做的。
 */

import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { color, rgb, space, text, useStyles } from '../../ui/theme';
import { stickerSize } from '../layout';
import { descBool, resolveResource, stampSource } from '../resolve';

export function SekaiStamp({
  payload,
  desc,
  single,
}: {
  payload: string;
  desc: Record<string, string>;
  single: boolean;
}) {
  const styles = useStyles(createStyles);
  const { width } = useWindowDimensions();
  const [failed, setFailed] = useState(false);

  const url = descBool(desc, 'custom') ? resolveResource(payload, 'sticker') : stampSource(payload);
  const size = stickerSize(width, single);
  const fallback = descBool(desc, 'custom') ? '[sticker]' : `[${(payload || '').trim() || 'stamp'}]`;

  if (!url || failed) {
    return <Text style={styles.broken}>{fallback}</Text>;
  }

  return (
    <View style={single ? styles.singleWrapper : styles.inlineWrapper}>
      <Image
        source={url}
        style={single ? { width: size, height: size } : { height: size, width: size }}
        contentFit="contain"
        cachePolicy="memory-disk"
        recyclingKey={url}
        onError={() => setFailed(true)}
        accessibilityLabel={fallback}
      />
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
  // 单贴纸整条消息：块级、靠左、留点上下空
  singleWrapper: { alignSelf: 'flex-start', marginVertical: space.xs },
  // 行内贴纸：跟文字排在一行里
  inlineWrapper: { marginHorizontal: space.xs, alignSelf: 'center' },
  broken: { color: rgb(color.fgMuted), fontSize: text.lg },
});
}
