/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 圆形头像：有 avatarUrl 用图，加载失败或没有就回落到「首字母 + 身份色」。
 * 身份色和哈希与上游 memberAvatar 一致（FNV-1a 取八色之一），
 * 所以同一个人在任何界面都是同一个颜色。
 */

import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { identity, identityInk, identityIndex, rgb } from './theme';

/** 首个「字符」而不是首个 UTF-16 码元：昵称以 emoji 开头时不会切出半个代理对。 */
function initial(name: string): string {
  return (Array.from(name.trim())[0] ?? '?').toUpperCase();
}

export function Avatar({
  name,
  avatarUrl,
  size = 36,
  /** 图片回收键：换会话/换人时避免 expo-image 复用上一个人的缓存 */
  seed,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: number;
  seed?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const index = identityIndex(name);

  // 按 URL 记失败：对方换了头像后不该继续沿用上一次的失败状态
  if (avatarUrl && failedUrl !== avatarUrl) {
    return (
      <Image
        source={avatarUrl}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={seed ?? avatarUrl}
        onError={() => setFailedUrl(avatarUrl)}
      />
    );
  }

  return (
    <View
      style={[
        styles.badge,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: rgb(identity[index]) },
      ]}
    >
      <Text style={[styles.badgeText, { color: rgb(identityInk[index]), fontSize: size * 0.42 }]}>
        {initial(name)}
      </Text>
    </View>
  );
}

/** 身份色与配色无关（八色固定），不需要跟着 setPalette 重建。 */
const styles = StyleSheet.create({
  badge: { alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontWeight: '700' },
});
