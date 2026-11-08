/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 的 Reply。payload 是时间戳，预览文字在客户端反查（上游 lookupReply）。
 * 点一下跳到那条消息；查不到就显示「回复消息」，与上游一致。
 */

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, rgb, space, text } from '../../ui/theme';
import { ReplyIcon } from './icons';

export type ReplyLookup = (ts: number) => { sender: string; body: string } | undefined;

export function SekaiReply({
  payload,
  preview,
  lookup,
  onJumpTo,
}: {
  payload: string;
  /** v1 的 `[re:ts|预览]` 自带预览，就不必反查 */
  preview?: string;
  lookup?: ReplyLookup;
  onJumpTo?: (ts: number) => void;
}) {
  const ts = Number(payload);
  const valid = Number.isFinite(ts) && ts > 0;

  let label = preview ?? '';
  if (!label && valid && lookup) {
    const target = lookup(ts);
    if (target) {
      // 被回复的消息自己可能也带 Reply token（回复套回复）：预览里剥掉，只留可见文字
      const visible = target.body.replace(/^(?:<\$SEKAI:(?:Reply|Re)[^>]*>[ \t]*)+/, '');
      const body = visible.replace(/\s+/g, ' ').trim();
      label = target.sender ? `${target.sender}: ${body}` : body;
    }
  }
  if (!label) label = '回复消息';

  return (
    <Pressable
      style={styles.chip}
      onPress={() => {
        if (valid) onJumpTo?.(ts);
      }}
      accessibilityRole="button"
      accessibilityLabel={`跳转到回复的那条消息：${label}`}
    >
      <View style={styles.accent}>
        <ReplyIcon size={12} color={rgb(color.accent)} />
      </View>
      <Text style={styles.content} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    alignSelf: 'flex-start',
    maxWidth: 360,
    marginBottom: space.xs,
    backgroundColor: rgb(color.surfaceCard),
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  accent: { paddingHorizontal: space.sm, paddingVertical: space.sm },
  content: {
    flexShrink: 1,
    color: rgb(color.fgMuted),
    fontSize: text.label,
    paddingVertical: space.sm,
    paddingRight: space.lg,
  },
});
