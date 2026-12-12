/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 输入 `[分类_关键字` 时的补全条。规则照上游 showStickerList：
 * 带下划线先按分类收窄，其余按「中文名 + 拼音」模糊匹配。
 * 选中后把光标前那段 `[…` 整段替换成完整写法。
 */

import { Image } from 'expo-image';
import { StyleSheet, Pressable, ScrollView, Text, View } from 'react-native';
import { color, radius, rgb, space, text, useStyles } from '../../ui/theme';
import { type Sticker, type StickerIndex, searchStickers } from '../stickers';

export function StickerSuggestions({
  index,
  query,
  onPick,
}: {
  index: StickerIndex;
  query: string;
  onPick: (sticker: Sticker) => void;
}) {
  const styles = useStyles(createStyles);
  const matches = searchStickers(index, query).slice(0, 40);
  if (!matches.length) return null;

  return (
    <View style={styles.bar}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        // 不加这个，第一次点会被拿去收起键盘，得点两次才生效
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.row}
      >
        {matches.map((sticker) => (
          <Pressable key={sticker.code} onPress={() => onPick(sticker)} style={styles.item}>
            <Image
              source={sticker.url}
              style={styles.image}
              contentFit="contain"
              cachePolicy="memory-disk"
              recyclingKey={sticker.code}
            />
            <Text style={styles.label} numberOfLines={1}>
              {sticker.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
  bar: {
    backgroundColor: rgb(color.surface),
    borderTopWidth: 1,
    borderTopColor: rgb(color.divider),
    paddingVertical: space.sm,
  },
  row: { paddingHorizontal: space.md, gap: space.md },
  item: { alignItems: 'center', width: 56 },
  image: { width: 44, height: 44 },
  label: { color: rgb(color.fgMuted), fontSize: text.micro, marginTop: 2 },
});
}
