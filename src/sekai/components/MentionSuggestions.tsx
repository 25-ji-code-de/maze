/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 输入 `@关键字` 时的补全条。候选与排序照上游 ui-autocomplete.js：
 * everyone（所有人）→ AI 人设 → 在线名单，按名字前缀过滤。
 * 选中项由调用方转成 SEKAI v2 Mention token 插入——其他端的渲染器
 * 现在只认 token 形态的 at，插纯文本 "@名字" 没人会渲染成提及。
 */

import { StyleSheet, Pressable, ScrollView, Text, View } from 'react-native';
import { color, radius, rgb, space, text, useStyles } from '../../ui/theme';

export type MentionCandidate = {
  type: 'all' | 'ai' | 'user';
  /** user：user.id（guest:<uuid> / sekai:<sub>）；ai：人设名；all：空串 */
  id: string;
  /** 显示名，也是过滤匹配的对象 */
  name: string;
  /** 次级说明（所有人 / AI / 账号 / 访客） */
  detail: string;
};

const TYPE_RANK: Record<MentionCandidate['type'], number> = { all: 0, ai: 1, user: 2 };

/** 按名字前缀过滤 + 排序（all → ai → user，名字升序）。空查询 = 全部候选。 */
export function filterMentionCandidates(
  candidates: MentionCandidate[],
  query: string,
): MentionCandidate[] {
  const lower = query.toLowerCase();
  return candidates
    .filter((candidate) => candidate.name.toLowerCase().startsWith(lower))
    .sort((a, b) => TYPE_RANK[a.type] - TYPE_RANK[b.type] || a.name.localeCompare(b.name))
    .slice(0, 10);
}

export function MentionSuggestions({
  candidates,
  query,
  onPick,
}: {
  candidates: MentionCandidate[];
  query: string;
  onPick: (candidate: MentionCandidate) => void;
}) {
  const styles = useStyles(createStyles);
  const matches = filterMentionCandidates(candidates, query);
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
        {matches.map((candidate) => (
          <Pressable
            key={`${candidate.type}:${candidate.id || candidate.name}`}
            onPress={() => onPick(candidate)}
            style={styles.item}
          >
            <Text style={styles.name} numberOfLines={1}>
              @{candidate.name}
            </Text>
            <Text style={styles.detail} numberOfLines={1}>
              {candidate.detail}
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
  row: { paddingHorizontal: space.md, gap: space.sm },
  item: {
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: rgb(color.surfaceSunken),
    maxWidth: 160,
  },
  name: { color: rgb(color.accent), fontSize: text.sm, fontWeight: '600' },
  detail: { color: rgb(color.fgSubtle), fontSize: text.micro, marginTop: 1 },
});
}
