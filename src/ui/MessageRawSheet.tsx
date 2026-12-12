/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 消息长按动作面板 + 原始正文查看。模式抄 MembersSheet（Modal 底部面板）。
 */

import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { color, font, radius, rgb, space, text, useStyles } from './theme';

function createActionsStyles() {
  return StyleSheet.create({
    scrim: { flex: 1, backgroundColor: rgb(color.scrim, 0.6), justifyContent: 'flex-end' },
    sheet: {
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
    action: {
      paddingHorizontal: space.xl,
      paddingVertical: space.lg,
      borderBottomWidth: 1,
      borderBottomColor: rgb(color.divider),
    },
    actionText: { color: rgb(color.fg), fontSize: text.md },
    actionDanger: { color: rgb(color.danger), fontSize: text.md },
    body: {
      paddingHorizontal: space.xl,
      paddingVertical: space.lg,
      color: rgb(color.fg),
      fontSize: text.sm,
      fontFamily: font.mono,
    },
    empty: { color: rgb(color.fgSubtle), fontSize: text.sm, padding: space.xl },
  });
}

/** 长按消息后的动作：回复 / 查看原始 / 取消 */
export function MessageActionsSheet({
  visible,
  onReply,
  onViewRaw,
  onClose,
}: {
  visible: boolean;
  onReply?: () => void;
  onViewRaw: () => void;
  onClose: () => void;
}) {
  const styles = useStyles(createActionsStyles);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.header}>
            <Text style={styles.title}>消息</Text>
            <Pressable onPress={onClose} hitSlop={10}>
              <Text style={styles.close}>取消</Text>
            </Pressable>
          </View>
          {onReply ? (
            <Pressable
              style={styles.action}
              onPress={() => {
                onClose();
                onReply();
              }}
            >
              <Text style={styles.actionText}>回复</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={styles.action}
            onPress={() => {
              onClose();
              onViewRaw();
            }}
          >
            <Text style={styles.actionText}>查看原始</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** 原始正文（SEKAI 标记原样，不 tokenize） */
export function RawMessageSheet({
  visible,
  body,
  onClose,
}: {
  visible: boolean;
  body: string;
  onClose: () => void;
}) {
  const styles = useStyles(createActionsStyles);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.header}>
            <Text style={styles.title}>原始消息</Text>
            <Pressable onPress={onClose} hitSlop={10}>
              <Text style={styles.close}>关闭</Text>
            </Pressable>
          </View>
          <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ paddingBottom: space.lg }}>
            {body ? (
              <Text style={styles.body} selectable>
                {body}
              </Text>
            ) : (
              <Text style={styles.empty}>(空)</Text>
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
