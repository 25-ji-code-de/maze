/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 主界面：三栏（公开频 / 私信 / 好友）横向分页 + 顶部分段标题。
 *
 * 与上游的关系：上游是「图标轨 + 单主栏互斥」，三栏并置是本项目的选择。
 * 借鉴它的两条纪律——面板只挂载一次、只切可见性（滚动/筛选/分页状态天然保留）；
 * 同一时刻只有一个「焦点栏」，硬件返回键和深链都以它为准。
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import type { Settings } from '../config';
import { dmStore } from '../net/dm/store';
import { chatStore, type Status } from '../store';
import { friendsStore } from '../net/friends/store';
import { incomingCount } from '../net/friends/types';
import { BrandLogotype } from './Brand';
import { DmPane } from './DmPane';
import { FriendsPane } from './FriendsPane';
import { DmIcon, FriendsIcon, RoomsIcon } from './PaneIcons';
import { RoomsPane } from './RoomsPane';
import { color, radius, rgb, space, text, useStyles } from './theme';

export type MainPane = 'rooms' | 'dm' | 'friends';

const PANES: readonly MainPane[] = ['rooms', 'dm', 'friends'];
const LABELS: Record<MainPane, string> = { rooms: '公开频', dm: '私信', friends: '好友' };

const STATUS_TEXT: Record<Status, string> = {
  idle: '未连接',
  connecting: '连接中…',
  online: '在线',
  offline: '离线',
  auth_failed: '设备凭据无效',
};

export function MainScreen({
  settings,
  pane,
  onPaneChange,
  onOpenRoom,
  onOpenManaged,
  onEnterTarget,
  onOpenDm,
  onOpenFriendDm,
  onOpenSettings,
}: {
  settings: Settings;
  pane: MainPane;
  onPaneChange: (pane: MainPane) => void;
  /** 官方频道 / 旧房间 / 64hex 私密房 */
  onOpenRoom: (room: string) => void;
  /** ManagedRoom（r_ 房间） */
  onOpenManaged: (roomId: string) => void;
  /** 页头「＋」：解析 id / 邀请链接并加入，返回错误文案（null = 成功） */
  onEnterTarget: (input: string) => Promise<string | null>;
  onOpenDm: (id: string, peerName: string) => void;
  onOpenFriendDm: (peerId: string, displayName: string) => void;
  onOpenSettings: () => void;
}) {
  const styles = useStyles(createStyles);
  const { width } = useWindowDimensions();
  const pager = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const index = Math.max(0, PANES.indexOf(pane));
  const first = useRef(true);
  /**
   * 程序化滚动正在进行。
   * 动画被打断时 onMomentumScrollEnd 会带着起点 offset 回来；不设这个门闩，
   * 点「私信」会被这次事件当成「用户滑回了左栏」，界面直接弹回去。
   */
  const rollingTo = useRef<number | null>(null);

  // 唯一的驱动点：index 变了才滚。点击只改 state，不自己再滚一次。
  useEffect(() => {
    const animated = !first.current;
    first.current = false;
    rollingTo.current = animated ? index : null;
    pager.current?.scrollTo({ x: index * width, animated });
    // 动画没触发 momentum end 时的兜底（例如距离为 0）
    const timer = setTimeout(() => {
      rollingTo.current = null;
    }, 500);
    return () => clearTimeout(timer);
  }, [index, width]);

  const goTo = (next: MainPane) => onPaneChange(next);

  const dmUnread = useSyncExternalStore(
    dmStore.subscribe,
    () => dmStore.getState().conversations.reduce((n, c) => n + (c.hidden ? 0 : c.unread), 0),
  );
  const friendWanted = useSyncExternalStore(friendsStore.subscribe, () =>
    incomingCount(friendsStore.getState().people),
  );
  /** 连接状态是全局的（不属于某一栏），跟品牌一起放在页头 */
  const chat = useSyncExternalStore(chatStore.subscribe, chatStore.getState);
  const statusLine = [
    STATUS_TEXT[chat.status],
    chat.upstream === 'down' ? '上游断开' : null,
    chat.detail || null,
  ]
    .filter(Boolean)
    .join(' · ');

  /** 公开频角标 = 所有已订阅旧房间的未读之和（用户房还没有未读统计） */
  const roomsUnread = Object.values(chat.unread).reduce((sum, value) => sum + (value || 0), 0);
  const badges: Partial<Record<MainPane, number>> = {
    rooms: roomsUnread,
    dm: dmUnread,
    friends: friendWanted,
  };

  // 加入房间：临时入口。房间大厅接好之后这里换成大厅/创建的入口。
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinDraft, setJoinDraft] = useState('');
  const [joinError, setJoinError] = useState('');

  const [joinBusy, setJoinBusy] = useState(false);

  const join = async () => {
    const raw = joinDraft.trim();
    if (!raw) return;
    setJoinBusy(true);
    const failure = await onEnterTarget(raw);
    setJoinBusy(false);
    if (failure) {
      setJoinError(failure);
      return;
    }
    setJoinError('');
    setJoinDraft('');
    setJoinOpen(false);
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerMain}>
          <BrandLogotype width={96} color={rgb(color.fg)} />
          <Text style={styles.status} numberOfLines={1}>
            {statusLine}
          </Text>
        </View>
        <View style={styles.headerActions}>
          {pane === 'rooms' ? (
            <Pressable onPress={() => setJoinOpen(true)} hitSlop={12}>
              <Text style={styles.plus}>＋</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={onOpenSettings} hitSlop={12}>
            <Text style={styles.action}>设置</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onMomentumScrollEnd={(event) => {
          const landed = Math.round(event.nativeEvent.contentOffset.x / Math.max(1, width));
          if (rollingTo.current !== null) {
            // 只有落到目标页才算这次程序化滚动结束；其它 offset 是动画中途态
            if (landed !== rollingTo.current) return;
            rollingTo.current = null;
          }
          const next = PANES[Math.min(PANES.length - 1, Math.max(0, landed))];
          if (next && next !== pane) onPaneChange(next);
        }}
        style={styles.pager}
        contentContainerStyle={styles.pagerContent}
      >
        <View style={[styles.page, { width }]}>
          <RoomsPane settings={settings} onOpenLegacy={onOpenRoom} onOpenManaged={onOpenManaged} />
        </View>
        <View style={[styles.page, { width }]}>
          <DmPane
            active={pane === 'dm'}
            onOpen={onOpenDm}
            onLoginRequired={onOpenSettings}
          />
        </View>
        <View style={[styles.page, { width }]}>
          <FriendsPane
            settings={settings}
            active={pane === 'friends'}
            onLoginRequired={onOpenSettings}
            onMessage={onOpenFriendDm}
          />
        </View>
      </ScrollView>

      <View style={styles.tabBar}>
        {PANES.map((item) => {
          const badge = badges[item] ?? 0;
          const active = item === pane;
          const tint = active ? rgb(color.accent) : rgb(color.fgMuted);
          return (
            <Pressable
              key={item}
              style={styles.tabItem}
              onPress={() => goTo(item)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <View>
                {item === 'rooms' ? (
                  <RoomsIcon size={21} color={tint} />
                ) : item === 'dm' ? (
                  <DmIcon size={21} color={tint} />
                ) : (
                  <FriendsIcon size={21} color={tint} />
                )}
                {badge > 0 ? (
                  <View style={styles.dot}>
                    <Text style={styles.dotText}>{badge > 99 ? '99+' : badge}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {LABELS[item]}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Modal
        visible={joinOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setJoinOpen(false)}
      >
        <Pressable style={styles.scrim} onPress={() => setJoinOpen(false)}>
          {/* 卡片吃掉点击，别让点输入框把弹窗关掉 */}
          <Pressable style={styles.sheet} onPress={() => undefined}>
            <Text style={styles.sheetTitle}>加入房间</Text>
            <TextInput
              style={styles.input}
              value={joinDraft}
              onChangeText={setJoinDraft}
              placeholder="nightcord-default"
              placeholderTextColor={rgb(color.fgSubtle)}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              returnKeyType="go"
              editable={!joinBusy}
              onSubmitEditing={() => void join()}
            />
            {joinError ? <Text style={styles.joinError}>{joinError}</Text> : null}
            <Text style={styles.hint}>
              可以粘贴：频道名（如 nightcord-default）、r_ 开头的房间 id、64 位私密房 id，
              或者带 #invite= 的邀请链接。
            </Text>
            <View style={styles.sheetActions}>
              <Pressable onPress={() => setJoinOpen(false)} hitSlop={8}>
                <Text style={styles.cancel}>取消</Text>
              </Pressable>
              <Pressable style={styles.ok} onPress={() => void join()} disabled={joinBusy}>
                <Text style={styles.okText}>{joinBusy ? '处理中…' : '加入'}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: rgb(color.canvas) },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.xl,
      paddingTop: space.md,
      paddingBottom: space.sm,
    },
    headerMain: { flexShrink: 1 },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
    plus: { color: rgb(color.accent), fontSize: 22, lineHeight: 24 },
    status: { color: rgb(color.fgMuted), fontSize: text.label, marginTop: 2 },
    action: { color: rgb(color.accent), fontSize: text.sm },
    tabBar: {
      flexDirection: 'row',
      paddingTop: space.md,
      paddingBottom: space.sm,
      borderTopWidth: 1,
      borderTopColor: rgb(color.divider),
    },
    tabItem: { flex: 1, alignItems: 'center', gap: 4 },
    tabLabel: { color: rgb(color.fgMuted), fontSize: text.meta },
    tabLabelActive: { color: rgb(color.accent), fontWeight: '600' },
    dot: {
      position: 'absolute',
      top: -5,
      right: -12,
      minWidth: 16,
      height: 16,
      paddingHorizontal: 4,
      borderRadius: radius.full,
      backgroundColor: rgb(color.warning),
      alignItems: 'center',
      justifyContent: 'center',
    },
    dotText: { color: rgb(color.fgOnAccent), fontSize: 9, fontWeight: '700' },
    pager: { flex: 1 },
    pagerContent: { flexGrow: 1 },
    page: { flex: 1 },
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
      gap: space.md,
    },
    sheetTitle: { color: rgb(color.fg), fontSize: text.lg, fontWeight: '600' },
    input: {
      color: rgb(color.fg),
      backgroundColor: rgb(color.surfaceSunken),
      borderRadius: radius.md,
      paddingHorizontal: space.lg,
      paddingVertical: space.md,
      fontSize: text.md,
    },
    joinError: { color: rgb(color.danger), fontSize: text.label },
    hint: { color: rgb(color.fgSubtle), fontSize: text.label, lineHeight: 17 },
    sheetActions: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: space.xl,
      marginTop: space.xs,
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
