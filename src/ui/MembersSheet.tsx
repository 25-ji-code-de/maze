/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 在线列表面板。上游在侧栏有一列成员，手机上做成从房间头部点开的浮层。
 *
 * 头像先不做真实图片（那要改消息表存 avatarUrl），但沿用上游的默认方案：
 * 名字首字符 + 按 FNV-1a 从八种身份色里挑一个（identityIndex 早就实现了），
 * 所以同一个人在任何地方都是同一个颜色。
 */

import { Image } from 'expo-image';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Member } from '../sekai/presence';
import { color, identity, identityInk, identityIndex, radius, rgb, space, text } from './theme';

function initial(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}

export function MemberAvatar({ member, size = 36 }: { member: Member; size?: number }) {
  const tint = identity[identityIndex(member.name)];
  const ink = identityInk[identityIndex(member.name)];
  const [failed, setFailed] = useState(false);

  if (member.avatarUrl && !failed) {
    return (
      <Image
        source={member.avatarUrl}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={member.id}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <View
      style={[
        styles.badge,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: rgb(tint) },
      ]}
    >
      <Text style={[styles.badgeText, { color: rgb(ink), fontSize: size * 0.42 }]}>
        {initial(member.name)}
      </Text>
    </View>
  );
}

export function MembersSheet({
  visible,
  members,
  onClose,
}: {
  visible: boolean;
  members: Member[];
  onClose: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose}>
        {/* 面板本身要吃掉点击，否则点名单就关掉了 */}
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.header}>
            <Text style={styles.title}>在线 · {members.length}</Text>
            <Pressable onPress={onClose} hitSlop={10}>
              <Text style={styles.close}>关闭</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.list}>
            {members.length === 0 ? (
              <Text style={styles.empty}>还没有拿到在线名单</Text>
            ) : (
              members.map((member) => (
                <View key={member.id} style={styles.row}>
                  <MemberAvatar member={member} />
                  <Text style={styles.name} numberOfLines={1}>
                    {member.name}
                  </Text>
                  {member.authenticated ? <Text style={styles.verified}>SEKAI Pass</Text> : null}
                </View>
              ))
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: rgb(color.scrim, 0.6), justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '70%',
    backgroundColor: rgb(color.surface),
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingBottom: space.xl,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.xl,
    paddingVertical: space.lg,
    borderBottomWidth: 1,
    borderBottomColor: rgb(color.divider),
  },
  title: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
  close: { color: rgb(color.accent), fontSize: text.sm },
  list: { paddingVertical: space.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.lg,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
  },
  name: { flexShrink: 1, color: rgb(color.fg), fontSize: text.md },
  verified: { color: rgb(color.fgSubtle), fontSize: text.micro, marginLeft: 'auto' },
  badge: { alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontWeight: '700' },
  empty: { color: rgb(color.fgMuted), fontSize: text.sm, padding: space.xl },
});
