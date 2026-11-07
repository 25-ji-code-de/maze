/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 贴纸选择条。官方贴纸库是 stampNNNN.png，但编号不是连续的
 * （0001–0060 里只有 30 个存在），所以不能按编号列表摆一排数字让人猜——
 * 直接显示图，加载失败的那一格自己消失。
 */

import { Image } from 'expo-image';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { color, radius, rgb, space, text } from '../../ui/theme';
import { stampSource } from '../resolve';

/** 探测过 0001–0060，存在的编号落在这个区间里。 */
const RANGE = 60;
const SIZE = 48;

export function StampPicker({ onPick }: { onPick: (id: string) => void }) {
  const [broken, setBroken] = useState<Record<string, true>>({});
  // 连续 6 个都挂掉就认为这个库没开，别让人对着空条发呆
  const [missingLibrary, setMissingLibrary] = useState(false);

  return (
    <View style={styles.wrapper}>
      {missingLibrary ? (
        <Text style={styles.hint}>贴纸库加载不出来（网络或服务问题）</Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          {Array.from({ length: RANGE }, (_, index) => {
            const id = `stamp${String(index + 1).padStart(4, '0')}`;
            if (broken[id]) return null;
            return (
              <Pressable key={id} onPress={() => onPick(id)} style={styles.item}>
                <Image
                  source={stampSource(id)}
                  style={styles.image}
                  contentFit="contain"
                  cachePolicy="memory-disk"
                  recyclingKey={id}
                  onError={() => {
                    setBroken((previous) => {
                      const next = { ...previous, [id]: true as const };
                      if (Object.keys(next).length >= 6 && index < 12) setMissingLibrary(true);
                      return next;
                    });
                  }}
                />
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { flexGrow: 1, flexShrink: 1 },
  row: { alignItems: 'center', gap: space.sm },
  item: {
    width: SIZE,
    height: SIZE,
    borderRadius: radius.sm,
    backgroundColor: rgb(color.surfaceSunken),
    alignItems: 'center',
    justifyContent: 'center',
  },
  image: { width: SIZE - 6, height: SIZE - 6 },
  hint: { color: rgb(color.fgMuted), fontSize: text.label },
});
