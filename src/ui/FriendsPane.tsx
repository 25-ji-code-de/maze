/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 主界面右栏：好友。上游有三段（我的好友 / 好友请求 / 添加好友），
 * 好友没有推送通道，进入/回到前台/下拉时才刷新。
 */

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { Settings } from '../config';
import { friendsManager } from '../net/friends/manager';
import { friendsStore } from '../net/friends/store';
import {
  friendCount,
  incomingCount,
  type FriendPerson,
} from '../net/friends/types';
import * as sekaiPass from '../net/sekai-pass';
import { Avatar } from './Avatar';
import { color, radius, rgb, space, text, useStyles } from './theme';

type Tab = 'friends' | 'requests' | 'add';

export function FriendsPane({
  settings,
  active,
  onLoginRequired,
  onMessage,
}: {
  settings: Settings;
  /** 当前是否显示在屏幕上（好友没有推送，靠这个触发刷新） */
  active: boolean;
  onLoginRequired: () => void;
  /** 好友行「发私信」：由 App 用 sourceType=friend 建会话 */
  onMessage: (peerId: string, displayName: string) => void;
}) {
  const styles = useStyles(createStyles);
  const [auth, setAuth] = useState(() => sekaiPass.current());
  const state = useSyncExternalStore(friendsStore.subscribe, friendsStore.getState);
  const [tab, setTab] = useState<Tab>('friends');
  const [query, setQuery] = useState('');

  useEffect(() => sekaiPass.subscribe(setAuth), []);

  const loggedIn = auth.authenticated;
  const direct = settings.mode === 'direct';

  useEffect(() => {
    if (!active || !loggedIn || !direct) return;
    void friendsManager.refresh();
  }, [active, loggedIn, direct]);

  if (!direct) {
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>好友只支持直连模式</Text>
        <Text style={styles.emptyBody}>自建中继（Shadow）没有社交接口。</Text>
      </View>
    );
  }

  if (!loggedIn) {
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>需要 SEKAI Pass</Text>
        <Text style={styles.emptyBody}>登录后才能添加好友、收发私信。</Text>
        <Pressable style={styles.loginButton} onPress={onLoginRequired}>
          <Text style={styles.loginText}>去登录</Text>
        </Pressable>
      </View>
    );
  }

  const requests = incomingCount(state.people);
  const friends = state.people.filter((person) => person.state === 'friends');
  const pendingList = state.people.filter(
    (person) => person.state === 'incoming' || person.state === 'outgoing',
  );
  const notice = [state.status, state.error].filter(Boolean).join(' · ');

  const message = (person: FriendPerson) =>
    onMessage(person.profile.id, person.profile.displayName || person.profile.id);

  const remove = (person: FriendPerson) => {
    Alert.alert(
      '删除好友',
      `确定删除 ${person.profile.displayName || person.profile.id}？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => void friendsManager.act(person.profile.id, 'remove', person.requestId),
        },
      ],
    );
  };

  const actionsFor = (person: FriendPerson) => {
    const busy = state.pending.includes(person.profile.id);
    if (person.state === 'friends') {
      return (
        <>
          <Action label="私信" onPress={() => message(person)} disabled={busy} />
          <Action
            label="删除"
            variant="danger"
            onPress={() => remove(person)}
            disabled={busy}
          />
        </>
      );
    }
    if (person.state === 'incoming') {
      return (
        <>
          <Action
            label="接受"
            primary
            onPress={() => void friendsManager.act(person.profile.id, 'accept', person.requestId)}
            disabled={busy}
          />
          <Action
            label="拒绝"
            onPress={() => void friendsManager.act(person.profile.id, 'decline', person.requestId)}
            disabled={busy}
          />
        </>
      );
    }
    if (person.state === 'outgoing') {
      return (
        <Action
          label="取消请求"
          onPress={() => void friendsManager.act(person.profile.id, 'cancel', person.requestId)}
          disabled={busy}
        />
      );
    }
    return (
      <Action
        label="添加"
        primary
        onPress={() => void friendsManager.act(person.profile.id, 'request')}
        disabled={busy}
      />
    );
  };

  return (
    <View style={styles.root}>
      <View style={styles.tabs}>
        <TabButton
          label={friends.length ? `我的好友 ${friends.length}` : '我的好友'}
          active={tab === 'friends'}
          onPress={() => setTab('friends')}
        />
        <TabButton
          label={requests ? `好友请求 ${requests}` : '好友请求'}
          active={tab === 'requests'}
          onPress={() => setTab('requests')}
        />
        <TabButton label="添加好友" active={tab === 'add'} onPress={() => setTab('add')} />
      </View>

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {tab === 'friends' ? (
        <FlatList
          data={friends}
          keyExtractor={(person) => person.profile.id}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={false}
              onRefresh={() => void friendsManager.refresh()}
              tintColor={rgb(color.fgMuted)}
            />
          }
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={styles.emptyTitle}>暂无好友</Text>
              <Text style={styles.emptyBody}>到「添加好友」里按昵称或 @用户名 搜索。</Text>
            </View>
          }
          renderItem={({ item }) => <PersonRow person={item} actions={actionsFor(item)} />}
        />
      ) : null}

      {tab === 'requests' ? (
        <FlatList
          data={pendingList}
          keyExtractor={(person) => person.profile.id}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={false}
              onRefresh={() => void friendsManager.refresh()}
              tintColor={rgb(color.fgMuted)}
            />
          }
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={styles.emptyTitle}>暂无好友请求</Text>
              <Text style={styles.emptyBody}>收到的请求会出现在这里。</Text>
            </View>
          }
          renderItem={({ item }) => (
            <PersonRow
              person={item}
              note={item.state === 'outgoing' ? '请求已发送，等待对方确认' : '对方想加你为好友'}
              actions={actionsFor(item)}
            />
          )}
        />
      ) : null}

      {tab === 'add' ? (
        <View style={styles.root}>
          <View style={styles.searchRow}>
            <TextInput
              style={styles.input}
              value={query}
              onChangeText={setQuery}
              placeholder="昵称、@用户名 或完整 ID"
              placeholderTextColor={rgb(color.fgSubtle)}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => void friendsManager.search(query)}
            />
            <Pressable style={styles.searchButton} onPress={() => void friendsManager.search(query)}>
              <Text style={styles.searchText}>{state.searching ? '搜索中…' : '搜索'}</Text>
            </Pressable>
          </View>

          <FlatList
            data={state.results}
            keyExtractor={(person) => person.profile.id}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <View style={styles.center}>
                <Text style={styles.emptyTitle}>
                  {state.searchNote || '搜索 Nightcord 用户'}
                </Text>
                <Text style={styles.emptyBody}>
                  对方必须用 SEKAI Pass 登录过 Nightcord 才能被搜到。
                </Text>
              </View>
            }
            renderItem={({ item }) => (
              <PersonRow
                person={item}
                note={item.state === 'friends' ? '已是好友' : undefined}
                actions={actionsFor(item)}
              />
            )}
          />
        </View>
      ) : null}
    </View>
  );
}

function TabButton({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const styles = useStyles(createStyles);
  return (
    <Pressable style={[styles.tabButton, active && styles.tabButtonActive]} onPress={onPress}>
      <Text style={[styles.tabText, active && styles.tabTextActive]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function Action({
  label,
  onPress,
  primary,
  variant,
  disabled,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  variant?: 'danger';
  disabled?: boolean;
}) {
  const styles = useStyles(createStyles);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[
        styles.action,
        primary && styles.actionPrimary,
        variant === 'danger' && styles.actionDanger,
        disabled && styles.actionDisabled,
      ]}
    >
      <Text
        style={[
          styles.actionText,
          primary && styles.actionTextPrimary,
          variant === 'danger' && styles.actionTextDanger,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function PersonRow({
  person,
  note,
  actions,
}: {
  person: FriendPerson;
  note?: string;
  actions: ReactNode;
}) {
  const styles = useStyles(createStyles);
  const name = person.profile.displayName || person.profile.id;
  return (
    <View style={styles.row}>
      <Avatar
        name={name}
        avatarUrl={person.profile.avatarUrl}
        seed={person.profile.id}
        size={40}
      />
      <View style={styles.rowMain}>
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {note || (person.profile.username ? `@${person.profile.username}` : 'SEKAI Pass 用户')}
        </Text>
      </View>
      <View style={styles.actions}>{actions}</View>
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: rgb(color.canvas) },
    tabs: {
      flexDirection: 'row',
      gap: space.sm,
      paddingHorizontal: space.xl,
      paddingTop: space.md,
      paddingBottom: space.sm,
    },
    tabButton: {
      flex: 1,
      paddingVertical: space.sm,
      borderRadius: radius.md,
      backgroundColor: rgb(color.surfaceSunken),
      alignItems: 'center',
    },
    tabButtonActive: { backgroundColor: rgb(color.accentFill) },
    tabText: { color: rgb(color.fgMuted), fontSize: text.label },
    tabTextActive: { color: rgb(color.fgOnAccent), fontWeight: '600' },
    notice: {
      color: rgb(color.fgMuted),
      fontSize: text.label,
      paddingHorizontal: space.xl,
      paddingVertical: space.xs,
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
    name: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
    sub: { color: rgb(color.fgSubtle), fontSize: text.label, marginTop: 2 },
    actions: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
    action: {
      paddingHorizontal: space.md,
      paddingVertical: space.xs,
      borderRadius: radius.md,
      backgroundColor: rgb(color.surfaceHover),
    },
    actionPrimary: { backgroundColor: rgb(color.accentFill) },
    actionDanger: { backgroundColor: rgb(color.danger, 0.18) },
    actionDisabled: { opacity: 0.45 },
    actionText: { color: rgb(color.fg), fontSize: text.label, fontWeight: '600' },
    actionTextPrimary: { color: rgb(color.fgOnAccent) },
    actionTextDanger: { color: rgb(color.danger) },
    searchRow: {
      flexDirection: 'row',
      gap: space.sm,
      paddingHorizontal: space.xl,
      paddingVertical: space.sm,
    },
    input: {
      flex: 1,
      color: rgb(color.fg),
      backgroundColor: rgb(color.surfaceSunken),
      borderRadius: radius.md,
      paddingHorizontal: space.lg,
      paddingVertical: space.md,
      fontSize: text.md,
    },
    searchButton: {
      paddingHorizontal: space.lg,
      justifyContent: 'center',
      borderRadius: radius.md,
      backgroundColor: rgb(color.accentFill),
    },
    searchText: { color: rgb(color.fgOnAccent), fontWeight: '600', fontSize: text.md },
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
