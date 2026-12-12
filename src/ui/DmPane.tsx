/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 主界面中栏：私信会话列表。头部由 MainScreen 提供，这里只负责内容。
 *
 * 对齐上游 js/ui/direct-messages.js：
 *   - 第二行是状态文案（不是最后一条消息，服务端也不下发正文）
 *   - 右侧时间只在 lastSeq≠0 时显示，今天 HH:mm、其它 M/D
 *   - 全部 / 请求 / 已隐藏 三个互斥过滤器；「全部」里不放收到的请求
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { dmManager } from '../net/dm/manager';
import { dmStore } from '../net/dm/store';
import {
  dmDetail,
  filterConversations,
  pendingRequestCount,
  type DmFilter,
} from '../net/dm/list';
import type { DmConversation } from '../net/dm/types';
import * as sekaiPass from '../net/sekai-pass';
import { Avatar } from './Avatar';
import { color, radius, rgb, space, text, useStyles } from './theme';
import { formatListTime } from './timestamp';

const FILTERS: ReadonlyArray<{ value: DmFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'requests', label: '请求' },
  { value: 'hidden', label: '已隐藏' },
];

export function DmPane({
  active,
  onOpen,
  onLoginRequired,
}: {
  /** 当前是否显示在屏幕上（触发同步） */
  active: boolean;
  onOpen: (id: string, peerName: string) => void;
  onLoginRequired: () => void;
}) {
  const styles = useStyles(createStyles);
  const state = useSyncExternalStore(dmStore.subscribe, dmStore.getState);
  const [filter, setFilter] = useState<DmFilter>('all');
  const auth = sekaiPass.current();
  const loggedIn = auth.authenticated;
  const myId = auth.authenticated && auth.sub ? `sekai:${auth.sub}` : '';
  /** mode=off 有两种：没登录（配置探测后仍是 off / 从未 ready）与服务端关闭 */
  const serverOff = state.mode === 'off' && state.ready === false && !loggedIn;

  useEffect(() => {
    if (!loggedIn || !active) return;
    void dmManager.sync().catch(() => {
      /* 状态行已提示 */
    });
  }, [loggedIn, active, state.ready]);

  if (!loggedIn) {
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>需要 SEKAI Pass</Text>
        <Text style={styles.emptyBody}>登录后才能收发私信。</Text>
        <Pressable style={styles.loginButton} onPress={onLoginRequired}>
          <Text style={styles.loginText}>去登录</Text>
        </Pressable>
      </View>
    );
  }

  if (state.mode === 'off') {
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>私信暂未开放</Text>
        <Text style={styles.emptyBody}>
          {serverOff ? '服务端未开启私信，或网络不可用。' : '服务端私信已关闭。'}
        </Text>
      </View>
    );
  }

  const all = state.conversations;
  const shown = filterConversations(all, filter, myId);
  const requests = pendingRequestCount(all, myId);
  const statusLine = [state.status, state.error].filter(Boolean).join(' · ');

  const rowTime = (item: DmConversation) =>
    item.lastSeq !== 0 ? formatListTime(item.updatedAt) : '';

  const restore = (item: DmConversation) => {
    void dmManager.action(item.id, 'hide', { hidden: false }).catch(() => undefined);
  };

  return (
    <View style={styles.root}>
      <View style={styles.filters}>
        {FILTERS.map(({ value, label }) => {
          const activeFilter = filter === value;
          const badge = value === 'requests' ? requests : value === 'hidden' ? all.filter((c) => c.hidden).length : 0;
          return (
            <Pressable
              key={value}
              style={[styles.filter, activeFilter && styles.filterActive]}
              onPress={() => setFilter(value)}
            >
              <Text style={[styles.filterText, activeFilter && styles.filterTextActive]}>
                {badge > 0 ? `${label} ${badge}` : label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {filter === 'all' && requests > 0 ? (
        <Pressable style={styles.banner} onPress={() => setFilter('requests')}>
          <Text style={styles.bannerText}>{requests} 个私信请求</Text>
          <Text style={styles.bannerAction}>查看</Text>
        </Pressable>
      ) : null}

      {statusLine ? <Text style={styles.status}>{statusLine}</Text> : null}

      <FlatList
        data={shown}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyTitle}>
              {filter === 'requests'
                ? '暂无私信请求'
                : filter === 'hidden'
                  ? '没有隐藏的会话'
                  : '还没有会话'}
            </Text>
            <Text style={styles.emptyBody}>
              {filter === 'requests'
                ? '对方发来的第一条消息会作为请求出现在这里。'
                : filter === 'hidden'
                  ? '隐藏的会话会出现在这里，点「恢复」取消隐藏。'
                  : '从房间成员资料或好友栏发起一段私信。'}
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            style={styles.row}
            onPress={() => onOpen(item.id, item.peer.displayName || item.peer.id)}
          >
            <Avatar
              name={item.peer.displayName || item.peer.id}
              avatarUrl={item.peer.avatarUrl}
              seed={item.peer.id}
              size={44}
            />
            <View style={styles.rowMain}>
              <Text style={styles.peer} numberOfLines={1}>
                {item.peer.displayName || item.peer.id}
              </Text>
              <Text style={styles.detail} numberOfLines={1}>
                {dmDetail(item, myId)}
              </Text>
            </View>
            <View style={styles.meta}>
              {rowTime(item) ? <Text style={styles.time}>{rowTime(item)}</Text> : null}
              {item.unread > 0 && !item.hidden ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{item.unread > 99 ? '99+' : item.unread}</Text>
                </View>
              ) : null}
              {item.hidden ? (
                <Pressable onPress={() => restore(item)} hitSlop={8}>
                  <Text style={styles.restore}>恢复</Text>
                </Pressable>
              ) : null}
            </View>
          </Pressable>
        )}
      />
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: rgb(color.canvas) },
    filters: {
      flexDirection: 'row',
      gap: space.sm,
      paddingHorizontal: space.xl,
      paddingTop: space.md,
      paddingBottom: space.sm,
    },
    filter: {
      paddingHorizontal: space.lg,
      paddingVertical: space.xs,
      borderRadius: radius.full,
      backgroundColor: rgb(color.surfaceSunken),
    },
    filterActive: { backgroundColor: rgb(color.accentFill) },
    filterText: { color: rgb(color.fgMuted), fontSize: text.label },
    filterTextActive: { color: rgb(color.fgOnAccent), fontWeight: '600' },
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginHorizontal: space.xl,
      marginBottom: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
      borderRadius: radius.md,
      backgroundColor: rgb(color.warning, 0.18),
    },
    bannerText: { color: rgb(color.fg), fontSize: text.sm },
    bannerAction: { color: rgb(color.accent), fontSize: text.sm, fontWeight: '600' },
    status: {
      color: rgb(color.fgMuted),
      fontSize: text.label,
      paddingHorizontal: space.xl,
      paddingTop: space.xs,
    },
    list: { paddingVertical: space.sm, flexGrow: 1 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.md,
      paddingHorizontal: space.xl,
      paddingVertical: space.lg,
    },
    rowMain: { flex: 1 },
    peer: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
    detail: { color: rgb(color.fgMuted), fontSize: text.sm, marginTop: 2 },
    meta: { alignItems: 'flex-end', gap: space.xs },
    time: { color: rgb(color.fgSubtle), fontSize: text.meta },
    badge: {
      minWidth: 20,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radius.full,
      backgroundColor: rgb(color.accentFill),
      alignItems: 'center',
    },
    badgeText: { color: rgb(color.fgOnAccent), fontSize: 11, fontWeight: '600' },
    restore: { color: rgb(color.accent), fontSize: text.label },
    center: { alignItems: 'center', justifyContent: 'center', padding: space.xl, flex: 1 },
    emptyTitle: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600', marginBottom: space.sm },
    emptyBody: { color: rgb(color.fgMuted), fontSize: text.sm, textAlign: 'center' },
    loginButton: {
      marginTop: space.xl,
      paddingHorizontal: space.xl,
      paddingVertical: space.md,
      borderRadius: radius.md,
      backgroundColor: rgb(color.accentFill),
    },
    loginText: { color: rgb(color.fgOnAccent), fontWeight: '600' },
  });
}
