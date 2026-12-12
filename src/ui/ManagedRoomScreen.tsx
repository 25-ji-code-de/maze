/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 用户房（ManagedRoom）会话页。与房间聊天页（ChatScreen）分开：
 * 协议不同、功能范围也不同——这里先做文本收发、历史分页、显示规则确认。
 * 贴纸/回复/上传/语音等留给后续按需补。
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Alert,
  BackHandler,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MESSAGE_MAX_LENGTH, type Settings } from '../config';
import { roomsApi } from '../net/rooms/api';
import { lobbyManager } from '../net/rooms/lobby';
import { managedRoom, managedStore } from '../net/rooms/session';
import type { RoomMessage, RoomVisibility } from '../net/rooms/types';
import { SekaiBody } from '../sekai/render';
import { color, radius, rgb, space, text, useStyles } from './theme';
import { formatMessageTime } from './timestamp';

const VISIBILITY_OPTIONS: ReadonlyArray<{ value: RoomVisibility; label: string }> = [
  { value: 'online', label: '在线' },
  { value: 'offline', label: '离线' },
  { value: 'hidden', label: '隐藏' },
];

export function ManagedRoomScreen({
  settings,
  roomId,
  onBack,
}: {
  settings: Settings;
  roomId: string;
  onBack: () => void;
}) {
  const styles = useStyles(createStyles);
  const state = useSyncExternalStore(managedStore.subscribe, managedStore.getState);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const listRef = useRef<FlatList<RoomMessage> | null>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    managedRoom.enter(roomId, settings);
    return () => {
      managedRoom.exit();
    };
    // settings 引用会抖动，进房只认 roomId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const send = async () => {
    const body = draft.trim();
    if (!body || busy || body.length > MESSAGE_MAX_LENGTH) return;
    setBusy(true);
    setDraft('');
    try {
      await managedRoom.send(body);
      requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
    } catch {
      setDraft(body);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!menuOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setMenuOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [menuOpen]);

  const leave = () => {
    setMenuOpen(false);
    Alert.alert('离开房间', '离开后需要重新加入才能看到新消息。', [
      { text: '取消', style: 'cancel' },
      {
        text: '离开',
        style: 'destructive',
        onPress: () => {
          setLeaving(true);
          void roomsApi
            .leave(roomId)
            .then(() => {
              lobbyManager.refreshMine();
              onBack();
            })
            .catch((failure) => {
              Alert.alert(
                '离开失败',
                failure instanceof Error ? failure.message : '请稍后重试。',
              );
            })
            .finally(() => setLeaving(false));
        },
      },
    ]);
  };

  const room = state.room;
  const subtitle = [
    room ? (state.role === 'owner' ? '房主' : '成员') : null,
    state.online ? `${state.online} 人在线` : null,
    room?.status === 'archived' ? '已归档' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <KeyboardAvoidingView style={styles.root} behavior="padding">
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={12}>
          <Text style={styles.action}>返回</Text>
        </Pressable>
        <View style={styles.headerCenter}>
          <Text style={styles.title} numberOfLines={1}>
            {room?.name || roomId}
          </Text>
          {subtitle ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={() => setMenuOpen((open) => !open)}
          hitSlop={12}
          style={styles.menuButton}
          accessibilityLabel="房间设置"
        >
          <Text style={styles.menuIcon}>⋯</Text>
        </Pressable>

        {menuOpen ? (
          <View style={styles.menu}>
            <Pressable style={styles.menuItem} onPress={leave} disabled={leaving}>
              <Text style={styles.menuLabel}>{leaving ? '离开中…' : '离开房间'}</Text>
              <Text style={styles.menuDescription}>离开后需要重新加入才能看到新消息。</Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {menuOpen ? (
        <Pressable style={styles.menuScrim} onPress={() => setMenuOpen(false)} />
      ) : null}

      {state.status ? <Text style={styles.status}>{state.status}</Text> : null}

      {state.visibilityRequired ? (
        <View style={styles.visibility}>
          <Text style={styles.visibilityText}>
            这个房间要求先确认在线状态，确认前不能收发消息。
          </Text>
          <View style={styles.visibilityActions}>
            {VISIBILITY_OPTIONS.map((option) => (
              <Pressable
                key={option.value}
                style={styles.visibilityButton}
                onPress={() => managedRoom.setVisibility(option.value)}
              >
                <Text style={styles.visibilityButtonText}>{option.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {state.moreBefore ? (
        <Pressable
          style={styles.older}
          onPress={() => void managedRoom.older()}
          disabled={state.loadingOlder}
        >
          <Text style={styles.olderText}>
            {state.loadingOlder ? '加载中…' : '加载更早的消息'}
          </Text>
        </Pressable>
      ) : null}

      <FlatList
        ref={listRef}
        data={[...state.messages, ...state.echoes]}
        keyExtractor={(item) => (item.seq > 0 ? String(item.seq) : item.clientMessageId)}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => {
          if (atBottom.current) {
            requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: false }));
          }
        }}
        onScroll={(event) => {
          const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
          atBottom.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 70;
        }}
        scrollEventThrottle={100}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {state.ready ? '还没有消息。发一条开启对话。' : '正在载入房间…'}
          </Text>
        }
        renderItem={({ item }) => {
          const mine = item.senderId === state.userId;
          const sender = item.sender?.displayName || '成员';
          return (
            <View style={[styles.bubbleRow, mine && styles.bubbleRowMine]}>
              <View style={[styles.bubble, mine && styles.bubbleMine]}>
                {!mine ? <Text style={styles.sender}>{sender}</Text> : null}
                <SekaiBody body={item.text} style={styles.body} />
                <Text style={styles.time}>{formatMessageTime(item.timestamp)}</Text>
                {state.pending.includes(item.clientMessageId) ? (
                  <Text style={styles.pending}>发送中…</Text>
                ) : null}
              </View>
            </View>
          );
        }}
      />

      {state.ready && room?.status !== 'archived' ? (
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="在房间里说点什么…"
            placeholderTextColor={rgb(color.fgSubtle)}
            maxLength={MESSAGE_MAX_LENGTH}
            multiline
          />
          <Pressable
            style={[styles.sendButton, (!draft.trim() || busy) && styles.sendDisabled]}
            onPress={() => void send()}
            disabled={!draft.trim() || busy}
          >
            <Text style={styles.sendText}>发送</Text>
          </Pressable>
        </View>
      ) : (
        <Text style={styles.composerLocked}>
          {state.visibilityRequired
            ? '请先确认显示状态'
            : room?.status === 'archived'
              ? '房间已归档，不能继续发言'
              : '连接中…'}
        </Text>
      )}
    </KeyboardAvoidingView>
  );
}

function createStyles() {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: rgb(color.canvas) },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: space.xl,
      paddingVertical: space.lg,
      borderBottomWidth: 1,
      borderBottomColor: rgb(color.divider),
    },
    headerCenter: { flex: 1, alignItems: 'center' },
    title: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
    subtitle: { color: rgb(color.fgSubtle), fontSize: 11, marginTop: 2 },
    action: { color: rgb(color.accent), fontSize: text.sm },
    menuButton: { width: 40, alignItems: 'flex-end' },
    menuIcon: { color: rgb(color.fgMuted), fontSize: 20, lineHeight: 22 },
    menu: {
      position: 'absolute',
      top: '100%',
      right: 0,
      width: 240,
      padding: 6,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: rgb(color.line, 0.12),
      backgroundColor: rgb(color.surfaceRaised),
      // Android 上 zIndex 不足以盖住后面的列表，elevation 才真正抬层级
      zIndex: 20,
      elevation: 12,
    },
    menuItem: { paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.sm },
    menuLabel: { color: rgb(color.fg), fontSize: text.sm, fontWeight: '500' },
    menuDescription: { color: rgb(color.fgMuted), fontSize: text.label, lineHeight: 17, marginTop: 4 },
    menuScrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 5 },
    status: {
      color: rgb(color.fgMuted),
      fontSize: text.sm,
      paddingHorizontal: space.xl,
      paddingTop: space.sm,
    },
    visibility: {
      margin: space.lg,
      padding: space.lg,
      borderRadius: radius.md,
      backgroundColor: rgb(color.surfaceCard),
      gap: space.md,
    },
    visibilityText: { color: rgb(color.fg), fontSize: text.sm, lineHeight: 20 },
    visibilityActions: { flexDirection: 'row', gap: space.sm },
    visibilityButton: {
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
      borderRadius: radius.md,
      backgroundColor: rgb(color.accentFill),
    },
    visibilityButtonText: { color: rgb(color.fgOnAccent), fontSize: text.sm, fontWeight: '600' },
    older: { alignItems: 'center', paddingVertical: space.md },
    olderText: { color: rgb(color.accent), fontSize: text.sm },
    list: { padding: space.lg, gap: space.sm, flexGrow: 1 },
    empty: { color: rgb(color.fgSubtle), textAlign: 'center', marginTop: 40, fontSize: text.sm },
    bubbleRow: { flexDirection: 'row', justifyContent: 'flex-start' },
    bubbleRowMine: { justifyContent: 'flex-end' },
    bubble: {
      maxWidth: '86%',
      backgroundColor: rgb(color.surfaceCard),
      borderRadius: radius.lg,
      paddingHorizontal: space.lg,
      paddingVertical: space.md,
      flexShrink: 1,
    },
    bubbleMine: { backgroundColor: rgb(color.accentDeep) },
    sender: { color: rgb(color.accentHover), fontSize: 11, marginBottom: 4, fontWeight: '600' },
    body: { color: rgb(color.fg), fontSize: text.md },
    time: { color: rgb(color.fgSubtle), fontSize: 10, marginTop: 4, alignSelf: 'flex-end' },
    pending: { color: rgb(color.fgSubtle), fontSize: 10, marginTop: 2 },
    composer: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: space.sm,
      padding: space.lg,
      borderTopWidth: 1,
      borderTopColor: rgb(color.divider),
    },
    input: {
      flex: 1,
      color: rgb(color.fg),
      backgroundColor: rgb(color.surfaceSunken),
      borderRadius: radius.md,
      paddingHorizontal: space.lg,
      paddingVertical: space.md,
      fontSize: text.md,
      maxHeight: 120,
    },
    sendButton: {
      paddingHorizontal: space.lg,
      paddingVertical: space.md + 2,
      borderRadius: radius.md,
      backgroundColor: rgb(color.accentFill),
    },
    sendDisabled: { opacity: 0.45 },
    sendText: { color: rgb(color.fgOnAccent), fontWeight: '600' },
    composerLocked: {
      color: rgb(color.fgMuted),
      fontSize: text.sm,
      textAlign: 'center',
      padding: space.xl,
      borderTopWidth: 1,
      borderTopColor: rgb(color.divider),
    },
  });
}
