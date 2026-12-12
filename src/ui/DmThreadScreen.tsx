/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 私信线程：一条会话的消息流 + 输入框。
 * 与 ChatScreen 分开——私信没有房间/语音/成员面板，协议也正交。
 * 消息 seq 升序 + 普通 FlatList（非 inverted）：DM 历史是 before/after 分页，
 * 与房间「永远贴底」的语义不同，MVP 先简单可靠。
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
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
import { dmManager } from '../net/dm/manager';
import { dmStore } from '../net/dm/store';
import type { DmConversation, DmMessage } from '../net/dm/types';
import { SekaiBody } from '../sekai/render';
import { Avatar } from './Avatar';
import { MessageActionsSheet, RawMessageSheet } from './MessageRawSheet';
import { formatMessageTime } from './timestamp';
import { color, radius, rgb, space, text, useStyles } from './theme';

type BannerAction = { label: string; primary?: boolean; run: () => Promise<unknown> };

function stateLabel(state: DmConversation['state'] | undefined): string {
  switch (state) {
    case 'pending':
      return '私信请求';
    case 'accepted':
      return '已接受';
    case 'rejected':
      return '已拒绝';
    default:
      return '私信';
  }
}

/** 接受前双方都不能继续发；rejected、隐藏态也不能。 */
function canSend(conversation: DmConversation | undefined): boolean {
  if (!conversation) return false;
  if (conversation.hidden) return false;
  if (conversation.state === 'pending' || conversation.state === 'rejected') return false;
  return true;
}

function bannerFor(
  conversation: DmConversation | undefined,
  myId: string,
): { text: string; actions: BannerAction[] } | null {
  if (!conversation) return null;
  const id = conversation.id;
  if (conversation.state === 'pending' && conversation.initiator !== myId) {
    return {
      text: '对方请求与你建立私信',
      actions: [
        { label: '接受', primary: true, run: () => dmManager.action(id, 'accept') },
        { label: '拒绝', run: () => dmManager.action(id, 'reject') },
      ],
    };
  }
  if (conversation.state === 'pending' && conversation.initiator === myId) {
    return { text: '等待对方接受私信请求…', actions: [] };
  }
  if (conversation.state === 'rejected') {
    return {
      text: '对方拒绝了此私信请求',
      actions: [
        {
          label: '隐藏会话',
          run: () => dmManager.action(id, 'hide', { hidden: true }),
        },
      ],
    };
  }
  return null;
}

export function DmThreadScreen({
  settings,
  conversationId,
  peerName,
  myId,
  onBack,
}: {
  settings: Settings;
  conversationId: string;
  peerName: string;
  myId: string;
  onBack: () => void;
}) {
  const styles = useStyles(createStyles);
  const state = useSyncExternalStore(dmStore.subscribe, dmStore.getState);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [rawView, setRawView] = useState<string | null>(null);
  /** 线程设置菜单（对齐上游「⋯」里的会话设置） */
  const [menuOpen, setMenuOpen] = useState(false);
  const listRef = useRef<FlatList<DmMessage> | null>(null);
  const atBottomRef = useRef(true);

  const conversation = state.conversations.find((item) => item.id === conversationId);
  const messages = state.activeId === conversationId ? state.messages : [];
  const pendingIds = new Set(state.sending);

  /** 引用回复：body 里的 ts → 消息（ReplyLookup 要 sender/body 形状） */
  const byTs = useMemo(() => {
    const map = new Map<number, { sender: string; body: string }>();
    for (const message of messages) {
      map.set(message.timestamp, {
        sender: message.senderId === myId ? '我' : peerName,
        body: message.text,
      });
    }
    return map;
  }, [messages, myId, peerName]);

  useEffect(() => {
    void dmManager.open(conversationId);
    return () => {
      dmManager.close();
    };
  }, [conversationId]);

  const markReadIfAtBottom = useCallback(() => {
    if (!atBottomRef.current) return;
    const last = messages.at(-1);
    if (last) void dmManager.read(conversationId, last.seq);
  }, [conversationId, messages]);

  useEffect(() => {
    markReadIfAtBottom();
  }, [messages, markReadIfAtBottom]);

  const send = async () => {
    const body = draft.trim();
    if (!body || body.length > MESSAGE_MAX_LENGTH || busy) return;
    setBusy(true);
    setDraft('');
    try {
      await dmManager.send(conversationId, { kind: 'text', text: body });
      requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
    } catch {
      setDraft(body);
    } finally {
      setBusy(false);
    }
  };

  const loadOlder = async () => {
    if (state.loadingHistory || !state.moreBefore) return;
    try {
      await dmManager.history(conversationId, true);
    } catch {
      /* 错误已尽量进 dmStore.error；分页失败不打断阅读 */
    }
  };

  const banner = bannerFor(conversation, myId);

  const act = async (kind: 'hide' | 'refuse') => {
    setMenuOpen(false);
    if (!conversation) return;
    try {
      if (kind === 'hide') {
        await dmManager.action(conversationId, 'hide', { hidden: !conversation.hidden });
      } else {
        await dmManager.action(conversationId, 'refuse', {
          refuseIncoming: !conversation.refuseIncoming,
        });
      }
    } catch {
      /* 错误会进 dmStore.error，顶部状态行显示 */
    }
  };

  // 菜单打开时，返回键先关菜单（后注册的监听优先）
  useEffect(() => {
    if (!menuOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setMenuOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [menuOpen]);

  return (
    // 与 ChatScreen 一致：edgeToEdge 下 Android 不会 adjustResize，必须 padding
    <KeyboardAvoidingView style={styles.root} behavior="padding">
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={12}>
          <Text style={styles.action}>返回</Text>
        </Pressable>
        <View style={styles.headerCenter}>
          <Avatar
            name={peerName}
            avatarUrl={conversation?.peer.avatarUrl}
            seed={conversation?.peer.id ?? conversationId}
            size={28}
          />
          <View style={styles.headerText}>
            <Text style={styles.title} numberOfLines={1}>
              {peerName}
            </Text>
            {conversation ? (
              <Text style={styles.subtitle} numberOfLines={1}>
                {stateLabel(conversation.state)}
              </Text>
            ) : null}
          </View>
        </View>
        <Pressable
          onPress={() => setMenuOpen((open) => !open)}
          hitSlop={12}
          style={styles.menuButton}
          accessibilityLabel="会话设置"
        >
          <Text style={styles.menuIcon}>⋯</Text>
        </Pressable>

        {menuOpen ? (
          <View style={styles.menu}>
            <MenuItem
              label={conversation?.refuseIncoming ? '解除拒收' : '拒收消息'}
              description={
                conversation?.refuseIncoming
                  ? '恢复接收对方的新消息。'
                  : '新消息将被拦截，发送者会收到通知。'
              }
              onPress={() => void act('refuse')}
            />
            <MenuItem
              label={conversation?.hidden ? '恢复显示' : '隐藏会话'}
              description={
                conversation?.hidden
                  ? '恢复显示消息和提醒。'
                  : '内容和通知将被隐藏，但消息仍会保存。'
              }
              onPress={() => void act('hide')}
            />
          </View>
        ) : null}
      </View>

      {menuOpen ? (
        <Pressable style={styles.menuScrim} onPress={() => setMenuOpen(false)} />
      ) : null}

      {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
      {banner ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>{banner.text}</Text>
          {banner.actions.map((action) => (
            <Pressable
              key={action.label}
              style={[styles.bannerButton, action.primary && styles.bannerButtonPrimary]}
              onPress={() => {
                setBusy(true);
                void action
                  .run()
                  .catch(() => undefined)
                  .finally(() => setBusy(false));
              }}
              disabled={busy}
            >
              <Text
                style={[
                  styles.bannerButtonText,
                  action.primary && styles.bannerButtonTextPrimary,
                ]}
              >
                {action.label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {state.moreBefore ? (
        <Pressable
          style={styles.older}
          onPress={() => void loadOlder()}
          disabled={state.loadingHistory}
        >
          <Text style={styles.olderText}>
            {state.loadingHistory ? '加载中…' : '加载更早的消息'}
          </Text>
        </Pressable>
      ) : null}

      {conversation?.hidden ? (
        <View style={styles.hiddenNotice}>
          <Text style={styles.hiddenTitle}>会话已隐藏</Text>
          <Text style={styles.hiddenBody}>
            新消息仍会保存，但不会提醒你。恢复显示后可查看全部记录。
          </Text>
          <Pressable style={styles.hiddenButton} onPress={() => void act('hide')}>
            <Text style={styles.hiddenButtonText}>恢复显示</Text>
          </Pressable>
        </View>
      ) : (
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => String(item.seq)}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => {
          if (atBottomRef.current) {
            requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: false }));
          }
        }}
        onScroll={(event) => {
          const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
          const distance = contentSize.height - contentOffset.y - layoutMeasurement.height;
          atBottomRef.current = distance < 70;
          if (atBottomRef.current) markReadIfAtBottom();
        }}
        scrollEventThrottle={100}
        ListEmptyComponent={<Text style={styles.empty}>还没有消息。发一条开启对话。</Text>}
        renderItem={({ item, index }) => {
          const mine = item.senderId === myId;
          // 连续同一人的消息只在第一条挂头像和名字，后面留等宽占位保持对齐
          const previous = index > 0 ? messages[index - 1] : undefined;
          const startsRun = !previous || previous.senderId !== item.senderId;
          return (
            <Pressable
              style={[styles.bubbleRow, mine && styles.bubbleRowMine]}
              onLongPress={() => setRawView(item.text)}
              delayLongPress={400}
            >
              {!mine ? (
                <View style={styles.avatarSlot}>
                  {startsRun ? (
                    <Avatar
                      name={peerName}
                      avatarUrl={conversation?.peer.avatarUrl}
                      seed={conversation?.peer.id ?? conversationId}
                      size={26}
                    />
                  ) : null}
                </View>
              ) : null}
              <View style={[styles.bubble, mine && styles.bubbleMine]}>
                {!mine && startsRun ? <Text style={styles.sender}>{peerName}</Text> : null}
                {settings.showRaw ? (
                  <Text style={styles.body} selectable>
                    {item.text}
                  </Text>
                ) : (
                  <SekaiBody
                    body={item.text}
                    style={styles.body}
                    lookup={(ts) => byTs.get(ts)}
                  />
                )}
                <Text style={styles.time}>{formatMessageTime(item.timestamp)}</Text>
                {pendingIds.has(item.clientMessageId) ? (
                  <Text style={styles.pending}>发送中…</Text>
                ) : null}
              </View>
            </Pressable>
          );
        }}
      />
      )}

      <RawMessageSheet
        visible={rawView !== null}
        body={rawView ?? ''}
        onClose={() => setRawView(null)}
      />

      {conversation?.hidden ? null : canSend(conversation) ? (
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder={
              conversation?.state === 'none' ? '发送第一条消息即为私信请求…' : '写一条私信…'
            }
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
          {conversation?.state === 'pending'
            ? conversation.initiator === myId
              ? '等待对方接受私信请求…'
              : '对方请求与你私信，请先接受'
            : conversation?.state === 'rejected'
              ? '此私信请求已被拒绝'
              : '暂时无法发送'}
        </Text>
      )}
    </KeyboardAvoidingView>
  );
}

function MenuItem({
  label,
  description,
  onPress,
}: {
  label: string;
  description: string;
  onPress: () => void;
}) {
  const styles = useStyles(createStyles);
  return (
    <Pressable style={styles.menuItem} onPress={onPress}>
      <Text style={styles.menuLabel}>{label}</Text>
      <Text style={styles.menuDescription}>{description}</Text>
    </Pressable>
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
    zIndex: 10,
  },
  headerCenter: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.md },
  headerText: { flexShrink: 1 },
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
  },
  menuItem: { paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.sm },
  menuLabel: { color: rgb(color.fg), fontSize: text.sm, fontWeight: '500' },
  menuDescription: { color: rgb(color.fgMuted), fontSize: text.label, lineHeight: 17, marginTop: 4 },
  menuScrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 5 },
  hiddenNotice: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.sm },
  hiddenTitle: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
  hiddenBody: { color: rgb(color.fgMuted), fontSize: text.sm, textAlign: 'center', lineHeight: 20 },
  hiddenButton: {
    marginTop: space.lg,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
    borderRadius: radius.md,
    backgroundColor: rgb(color.accentFill),
  },
  hiddenButtonText: { color: rgb(color.fgOnAccent), fontWeight: '600' },
  error: {
    color: rgb(color.danger),
    fontSize: text.sm,
    paddingHorizontal: space.xl,
    paddingTop: space.sm,
  },
  banner: {
    margin: space.lg,
    padding: space.lg,
    borderRadius: radius.md,
    backgroundColor: rgb(color.surfaceCard),
    gap: space.sm,
  },
  bannerText: { color: rgb(color.fg), fontSize: text.sm },
  bannerButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: rgb(color.surfaceHover),
  },
  bannerButtonPrimary: { backgroundColor: rgb(color.accentFill) },
  bannerButtonText: { color: rgb(color.fg), fontSize: text.sm, fontWeight: '600' },
  bannerButtonTextPrimary: { color: rgb(color.fgOnAccent) },
  older: { alignItems: 'center', paddingVertical: space.md },
  olderText: { color: rgb(color.accent), fontSize: text.sm },
  list: { padding: space.lg, gap: space.sm, flexGrow: 1 },
  empty: { color: rgb(color.fgSubtle), textAlign: 'center', marginTop: 40, fontSize: text.sm },
  bubbleRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'flex-start' },
  avatarSlot: { width: 26, marginRight: space.sm },
  bubbleRowMine: { justifyContent: 'flex-end' },
  bubble: {
    maxWidth: '86%',
    backgroundColor: rgb(color.surfaceCard),
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    // SekaiBody 根 View 不吃 style，块级元素（图/贴纸/代码）自己撑满气泡
    alignSelf: 'stretch',
    flexShrink: 1,
  },
  bubbleMine: { backgroundColor: rgb(color.accentDeep), alignSelf: 'flex-end' },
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
