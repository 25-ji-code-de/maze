/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 贴纸键盘：顶上是角色分页，下面是该角色的贴纸网格。
 * 打开时会收起系统键盘、占据原来键盘的位置，选完直接插入 `[分类_中文名]`。
 *
 * 为什么要分页而不是一长条：这个库有 900 多张，平铺根本翻不动。
 */

import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { color, radius, rgb, space, text, useStyles } from '../../ui/theme';
import {
  type StickerIndex,
  categoryLabel,
  isLoaded,
  loadStickerIndex,
  peekIndex,
} from '../stickers';

const COLUMNS = 4;

export function StickerKeyboard({ onPick }: { onPick: (code: string) => void }) {
  const styles = useStyles(createStyles);
  const { height } = useWindowDimensions();
  const [index, setIndex] = useState<StickerIndex>(() => peekIndex());
  const [category, setCategory] = useState<string>(() => peekIndex().categories[0] ?? 'ick');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (isLoaded()) return;
    let cancelled = false;
    void loadStickerIndex()
      .then((loaded) => {
        if (cancelled) return;
        setIndex(loaded);
        if (!loaded.categories.includes(category)) setCategory(loaded.categories[0] ?? 'ick');
        setFailed(loaded.all.length === 0);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [category]);

  const items = useMemo(() => index.byCategory.get(category) ?? [], [index, category]);
  const size = Math.max(56, Math.min(84, (Math.min(420, height * 0.4) - space.lg * 2) / COLUMNS - space.sm));

  if (failed) {
    return (
      <View style={styles.keyboard}>
        <Text style={styles.empty}>贴纸库加载失败（网络问题？）</Text>
      </View>
    );
  }

  return (
    <View style={[styles.keyboard, { height: Math.min(360, height * 0.42) }]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tabs}
      >
        {index.categories.map((item) => (
          <Pressable
            key={item}
            onPress={() => setCategory(item)}
            style={[styles.tab, item === category && styles.tabActive]}
          >
            <Text style={[styles.tabText, item === category && styles.tabTextActive]}>
              {categoryLabel(item)}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      <ScrollView contentContainerStyle={styles.grid} showsVerticalScrollIndicator>
        {items.map((sticker) => (
          <Pressable
            key={sticker.code}
            onPress={() => onPick(sticker.code)}
            style={[styles.cell, { width: size, height: size }]}
            accessibilityLabel={sticker.label}
          >
            <Image
              source={sticker.url}
              style={styles.image}
              contentFit="contain"
              cachePolicy="memory-disk"
              recyclingKey={sticker.code}
            />
          </Pressable>
        ))}
        {items.length === 0 ? <Text style={styles.empty}>这个分类还没有贴纸</Text> : null}
      </ScrollView>
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
  keyboard: {
    backgroundColor: rgb(color.surface),
    borderTopWidth: 1,
    borderTopColor: rgb(color.divider),
    paddingTop: space.sm,
  },
  tabs: { paddingHorizontal: space.md, gap: space.sm, alignItems: 'center', height: 40 },
  tab: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: rgb(color.surfaceSunken),
  },
  tabActive: { backgroundColor: rgb(color.accentFill) },
  tabText: { color: rgb(color.fgMuted), fontSize: text.label },
  tabTextActive: { color: rgb(color.fgOnAccent), fontWeight: '600' },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  cell: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    backgroundColor: rgb(color.surfaceSunken),
  },
  image: { width: '86%', height: '86%' },
  empty: { color: rgb(color.fgMuted), fontSize: text.sm, padding: space.lg },
});
}
