/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { normalizeRoom, type Settings } from '../config';
import { chatClient } from '../net/client';
import { chatStore, type Status } from '../store';
import { BrandLogotype } from './Brand';
import { color, radius, rgb } from './theme';
import { useSyncExternalStore } from 'react';

const STATUS_TEXT: Record<Status, string> = {
  idle: '未连接',
  connecting: '连接中…',
  online: '在线',
  offline: '离线',
  auth_failed: '设备凭据无效',
};

export function RoomListScreen({
  settings,
  onOpenRoom,
  onOpenSettings,
  onJoined,
}: {
  settings: Settings;
  onOpenRoom: (room: string) => void;
  onOpenSettings: () => void;
  onJoined: (rooms: string[]) => void;
}) {
  const state = useSyncExternalStore(chatStore.subscribe, chatStore.getState);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  const join = async () => {
    const room = normalizeRoom(draft.trim());
    if (!room) {
      setError('房间名只能用字母、数字、- 和 _');
      return;
    }
    setError('');
    setDraft('');
    await chatClient.addRoom(room);
    const rooms = chatStore.getState().rooms;
    onJoined(rooms);
    onOpenRoom(room);
  };

  const statusLine = [
    STATUS_TEXT[state.status],
    state.upstream === 'down' ? '上游断开' : null,
    state.detail || null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    // 与会话页一致：edge-to-edge 下键盘会覆盖窗口，需要主动为底部输入栏留出空间。
    <KeyboardAvoidingView style={styles.root} behavior="padding">
      <View style={styles.header}>
        <View>
          <BrandLogotype width={96} color={rgb(color.fg)} />
          <Text style={styles.status}>{statusLine}</Text>
        </View>
        <Pressable onPress={onOpenSettings} hitSlop={12}>
          <Text style={styles.action}>设置</Text>
        </Pressable>
      </View>

      <FlatList
        data={state.rooms}
        keyExtractor={(room) => room}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.empty}>还没有订阅任何房间</Text>}
        renderItem={({ item }) => {
          const unread = state.unread[item] ?? 0;
          const mentions = state.mentions[item] ?? 0;
          return (
            <Pressable style={styles.row} onPress={() => onOpenRoom(item)}>
              <Text style={styles.roomName}># {item}</Text>
              {item === settings.room ? <Text style={styles.current}>当前</Text> : null}
              {unread > 0 ? (
                <View style={[styles.badge, mentions > 0 && styles.badgeMention]}>
                  <Text style={styles.badgeText}>
                    {mentions > 0 ? '@' : ''}
                    {unread > 99 ? '99+' : unread}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        }}
      />

      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="加入房间，例如 nightcord-default"
          placeholderTextColor={rgb(color.fgSubtle)}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Pressable style={styles.joinButton} onPress={join}>
          <Text style={styles.joinText}>加入</Text>
        </Pressable>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: rgb(color.canvas) },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: rgb(color.divider),
  },
  status: { color: rgb(color.fgMuted), fontSize: 12, marginTop: 2 },
  action: { color: rgb(color.accent), fontSize: 14 },
  list: { paddingVertical: 8 },
  empty: { color: rgb(color.fgSubtle), textAlign: 'center', marginTop: 40, fontSize: 13 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  roomName: { color: rgb(color.fg), fontSize: 15, flex: 1 },
  current: { color: rgb(color.fgSubtle), fontSize: 11 },
  badge: {
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.full,
    backgroundColor: rgb(color.accentFill),
    alignItems: 'center',
  },
  badgeMention: { backgroundColor: rgb(color.warning) },
  badgeText: { color: rgb(color.fgOnAccent), fontSize: 11, fontWeight: '600' },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: rgb(color.divider),
  },
  input: {
    flex: 1,
    color: rgb(color.fg),
    backgroundColor: rgb(color.surfaceSunken),
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  joinButton: { paddingHorizontal: 16, paddingVertical: 11, borderRadius: radius.md, backgroundColor: rgb(color.accentFill) },
  joinText: { color: rgb(color.fgOnAccent), fontWeight: '600' },
  error: { color: rgb(color.danger), fontSize: 12, paddingHorizontal: 16, paddingBottom: 8 },
});
