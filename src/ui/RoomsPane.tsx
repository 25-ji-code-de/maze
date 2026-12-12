/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 主界面左栏：房间大厅。
 *   官方频道（旧聊天协议，访客可用）
 *   公开房间（ManagedRoom，需要 SEKAI Pass，点开先确认加入）
 *   我的房间（已加入的 ManagedRoom）
 *   已加入的旧房间（settings.rooms 里不是官方频道的那些）
 *
 * 加入房间的临时入口仍由页头「＋」承担（可粘房间 id / 邀请链接）。
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { Settings } from '../config';
import { lobbyManager, lobbyStore } from '../net/rooms/lobby';
import { legacyRoomLabel, type LobbyRoom, type RoomSummary } from '../net/rooms/types';
import * as sekaiPass from '../net/sekai-pass';
import { chatStore } from '../store';
import { color, radius, rgb, space, text, useStyles } from './theme';

type JoinTarget = { id: string; room: RoomSummary };

export function RoomsPane({
  settings,
  onOpenLegacy,
  onOpenManaged,
}: {
  settings: Settings;
  /** 官方频道 / 旧房间 / 64 位私密房：走现有聊天客户端 */
  onOpenLegacy: (room: string) => void;
  /** ManagedRoom：走新版房间会话 */
  onOpenManaged: (roomId: string) => void;
}) {
  const styles = useStyles(createStyles);
  const chat = useSyncExternalStore(chatStore.subscribe, chatStore.getState);
  const lobby = useSyncExternalStore(lobbyStore.subscribe, lobbyStore.getState);
  const [joinTarget, setJoinTarget] = useState<JoinTarget | null>(null);
  const [joinError, setJoinError] = useState('');
  const [joining, setJoining] = useState(false);

  const auth = sekaiPass.current();
  const loggedIn = auth.authenticated;

  useEffect(() => {
    lobbyManager.configure(settings);
    if (settings.mode === 'direct') void lobbyManager.load();
  }, [settings]);

  // 连接状态在页头；这里只显示大厅自己的状态，别再重复一遍

  /** 公开房间：先看是不是成员，不是就走「确认加入」 */
  const openPublicRoom = async (room: LobbyRoom) => {
    if (!loggedIn) {
      setJoinError('需要先用 SEKAI Pass 登录才能进入用户房。');
      return;
    }
    try {
      const info = await lobbyManager.inspect(room.id);
      if (info.role) onOpenManaged(room.id);
      else setJoinTarget({ id: room.id, room: info.room });
    } catch (failure) {
      setJoinError(failure instanceof Error ? failure.message : '无法访问此房间。');
    }
  };

  const join = async () => {
    if (!joinTarget) return;
    setJoining(true);
    try {
      await lobbyManager.join(joinTarget.id);
      onOpenManaged(joinTarget.id);
      setJoinTarget(null);
    } catch (failure) {
      setJoinError(failure instanceof Error ? failure.message : '加入失败，请稍后重试。');
    } finally {
      setJoining(false);
    }
  };

  /** 旧房间的未读/被 @ 角标；用户房暂不统计（没有通知通道） */
  const roomBadge = (room: string): string | undefined => {
    const unread = chat.unread[room] ?? 0;
    if (unread <= 0) return undefined;
    const mentions = chat.mentions[room] ?? 0;
    return `${mentions > 0 ? '@' : ''}${unread > 99 ? '99+' : unread}`;
  };

  const myRoomIds = new Set(lobby.myRooms.map((room) => room.id));
  const officialIds = new Set(lobby.official.map((room) => room.id));
  const legacyRooms = chat.rooms.filter((room) => !officialIds.has(room));

  const relayMode = settings.mode !== 'direct';

  return (
    <View style={styles.root}>
      {relayMode ? (
        <Text style={styles.hint}>
          房间大厅只支持直连官方后端。自建中继（Shadow）没有房间目录，只能进入已订阅的旧房间。
        </Text>
      ) : null}
      {lobby.status ? (
        <Text style={styles.status} numberOfLines={2}>
          {lobby.status}
        </Text>
      ) : null}

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={lobby.loading}
            onRefresh={() => void lobbyManager.load()}
            tintColor={rgb(color.fgMuted)}
          />
        }
      >
        {lobby.official.length ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>官方频道</Text>
            {lobby.official.map((room) => (
              <Row
                key={room.id}
                title={room.name}
                subtitle={room.description}
                tag={room.id === settings.room ? '当前 · 官方' : '官方'}
                badge={roomBadge(room.id)}
                onPress={() => onOpenLegacy(room.id)}
              />
            ))}
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            公开房间{lobby.publicRooms.length ? ` · ${lobby.publicRooms.length}` : ''}
          </Text>
          {lobby.loading && !lobby.loaded ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={rgb(color.accent)} />
              <Text style={styles.hint}>正在加载大厅…</Text>
            </View>
          ) : lobby.publicRooms.length === 0 ? (
            <Text style={styles.hint}>
              {lobby.discovery === false ? '服务端关闭了房间大厅。' : '还没有公开房间。'}
            </Text>
          ) : (
            lobby.publicRooms.map((room) => (
              <Row
                key={room.id}
                title={room.name}
                subtitle={room.description}
                tag={myRoomIds.has(room.id) ? '已加入' : undefined}
                onPress={() => void openPublicRoom(room)}
              />
            ))
          )}
          {lobby.publicCursor ? (
            <Pressable
              style={styles.more}
              onPress={() => void lobbyManager.loadMore()}
              disabled={lobby.loadingMore}
            >
              <Text style={styles.moreText}>{lobby.loadingMore ? '加载中…' : '加载更多'}</Text>
            </Pressable>
          ) : null}
        </View>

        {loggedIn ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>
              我的房间{lobby.myRooms.length ? ` · ${lobby.myRooms.length}` : ''}
            </Text>
            {lobby.myRooms.length === 0 ? (
              <Text style={styles.hint}>还没有加入用户房。公开房间和邀请链接会出现在这里。</Text>
            ) : (
              lobby.myRooms.map((room) => (
                <Row
                  key={room.id}
                  title={room.name || room.id}
                  subtitle={room.id}
                  onPress={() => onOpenManaged(room.id)}
                />
              ))
            )}
          </View>
        ) : null}

        {legacyRooms.length ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>已加入的旧房间</Text>
            {legacyRooms.map((room) => {
              return (
                <Row
                  key={room}
                  title={legacyRoomLabel(room)}
                  subtitle={room === settings.room ? `${room} · 当前房间` : room}
                  badge={roomBadge(room)}
                  onPress={() => onOpenLegacy(room)}
                />
              );
            })}
          </View>
        ) : null}

        {joinError ? <Text style={styles.error}>{joinError}</Text> : null}
      </ScrollView>

      <Modal
        visible={joinTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setJoinTarget(null)}
      >
        <Pressable style={styles.scrim} onPress={() => setJoinTarget(null)}>
          <Pressable style={styles.sheet} onPress={() => undefined}>
            <Text style={styles.sheetTitle}>加入房间</Text>
            <Text style={styles.roomName}>{joinTarget?.room.name}</Text>
            {joinTarget?.room.description ? (
              <Text style={styles.roomDescription}>{joinTarget.room.description}</Text>
            ) : null}
            <Text style={styles.hint}>
              {joinTarget?.room.visibilityPolicy === 'hidden'
                ? '这个房间要求先隐藏在线状态。'
                : joinTarget?.room.visibilityPolicy === 'offline'
                  ? '这个房间要求先显示为离线。'
                  : '加入后可以在房间设置里调整显示状态。'}
            </Text>
            <View style={styles.sheetActions}>
              <Pressable onPress={() => setJoinTarget(null)} hitSlop={8}>
                <Text style={styles.cancel}>取消</Text>
              </Pressable>
              <Pressable style={styles.ok} onPress={() => void join()} disabled={joining}>
                <Text style={styles.okText}>{joining ? '加入中…' : '加入'}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function Row({
  title,
  subtitle,
  tag,
  badge,
  onPress,
}: {
  title: string;
  subtitle?: string;
  tag?: string;
  badge?: string;
  onPress: () => void;
}) {
  const styles = useStyles(createStyles);
  return (
    <Pressable style={styles.row} onPress={onPress}>
      <View style={styles.rowMain}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.rowSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {tag ? <Text style={styles.tag}>{tag}</Text> : null}
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

function createStyles() {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: rgb(color.canvas) },
    status: { color: rgb(color.fgMuted), fontSize: text.label, paddingHorizontal: space.xl, paddingVertical: space.sm },
    content: { paddingBottom: space.xl },
    section: { marginTop: space.md },
    sectionTitle: {
      color: rgb(color.fgMuted),
      fontSize: text.label,
      fontWeight: '600',
      paddingHorizontal: space.xl,
      paddingBottom: space.xs,
    },
    loadingRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.xl, paddingVertical: space.md },
    hint: { color: rgb(color.fgSubtle), fontSize: text.sm, paddingHorizontal: space.xl, paddingVertical: space.xs, lineHeight: 19 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.xl,
      paddingVertical: space.lg,
    },
    rowMain: { flex: 1 },
    rowTitle: { color: rgb(color.fg), fontSize: text.md },
    rowSubtitle: { color: rgb(color.fgSubtle), fontSize: text.label, marginTop: 2 },
    tag: { color: rgb(color.accent), fontSize: text.meta },
    badge: {
      minWidth: 20,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radius.full,
      backgroundColor: rgb(color.accentFill),
      alignItems: 'center',
    },
    badgeText: { color: rgb(color.fgOnAccent), fontSize: 11, fontWeight: '600' },
    chevron: { color: rgb(color.fgSubtle), fontSize: 16 },
    more: { alignItems: 'center', paddingVertical: space.md },
    moreText: { color: rgb(color.accent), fontSize: text.sm },
    error: { color: rgb(color.danger), fontSize: text.label, paddingHorizontal: space.xl, paddingTop: space.md },
    scrim: {
      flex: 1,
      backgroundColor: rgb(color.scrim, 0.7),
      alignItems: 'center',
      justifyContent: 'center',
      padding: space.xxl,
    },
    sheet: {
      width: '100%',
      backgroundColor: rgb(color.surfaceRaised),
      borderRadius: radius.lg,
      padding: space.xl,
      gap: space.sm,
    },
    sheetTitle: { color: rgb(color.fgMuted), fontSize: text.label },
    roomName: { color: rgb(color.fg), fontSize: text.lg, fontWeight: '600' },
    roomDescription: { color: rgb(color.fgMuted), fontSize: text.sm, lineHeight: 20 },
    sheetActions: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: space.xl,
      marginTop: space.md,
    },
    cancel: { color: rgb(color.fgMuted), fontSize: text.md },
    ok: {
      paddingHorizontal: space.xl,
      paddingVertical: space.sm,
      borderRadius: radius.md,
      backgroundColor: rgb(color.accentFill),
    },
    okText: { color: rgb(color.fgOnAccent), fontWeight: '600', fontSize: text.md },
  });
}
