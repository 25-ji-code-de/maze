/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 在线列表面板。上游在侧栏有一列成员，手机上做成从房间头部点开的浮层。
 *
 * 头像统一走 Avatar：有 avatarUrl 就显示真实头像，没有（或加载失败）回落到
 * 「名字首字符 + 身份色」，同一个人在任何界面同一个颜色。
 */

import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Member } from '../sekai/presence';
import { Avatar } from './Avatar';
import { color, radius, rgb, space, text, useStyles } from './theme';

export function MembersSheet({
  visible,
  members,
  onClose,
  onDm,
  selfId,
  canDm,
}: {
  visible: boolean;
  members: Member[];
  onClose: () => void;
  /** 点「发私信」：带上 peerId，由调用方创建会话并打开线程 */
  onDm?: (peerId: string, peerName: string) => void;
  /** 自己的 user.id（跳过自己） */
  selfId?: string;
  /** 是否允许发起私信（已登录 SEKAI Pass + direct 模式） */
  canDm?: boolean;
}) {
  const styles = useStyles(createStyles);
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
                  <Avatar name={member.name} avatarUrl={member.avatarUrl} seed={member.id} />
                  <Text style={styles.name} numberOfLines={1}>
                    {member.name}
                  </Text>
                  {member.authenticated ? <Text style={styles.verified}>SEKAI Pass</Text> : null}
                  {canDm && onDm && member.authenticated && member.id !== selfId ? (
                    <Pressable
                      onPress={() => onDm(member.id, member.name)}
                      hitSlop={8}
                      style={styles.dmButton}
                    >
                      <Text style={styles.dmButtonText}>私信</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function createStyles() {
  return StyleSheet.create({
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
  dmButton: {
    marginLeft: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.md,
    backgroundColor: rgb(color.accentFill),
  },
  dmButtonText: { color: rgb(color.fgOnAccent), fontSize: text.label, fontWeight: '600' },
  empty: { color: rgb(color.fgMuted), fontSize: text.sm, padding: space.xl },
  });
}
