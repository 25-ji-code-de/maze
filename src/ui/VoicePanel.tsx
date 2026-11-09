/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { requestMicrophonePermission } from '../voice/adapter';
import type { VoiceMember, VoiceState } from '../voice/manager.ts';
import { voiceSession } from '../net/client';
import { chatStore } from '../store';
import { HeadsetIcon, MicIcon, MicOffIcon } from '../sekai/components/icons';
import { color, identity, identityIndex, identityInk, radius, rgb, space, text } from './theme';

/**
 * 语音频道 UI：Discord 式三段结构（对齐上游 voice-ui.js 的信息架构）——
 *
 *   VoiceToggle  聊天头部右上角的紧凑 pill：耳机图标 + 状态文字 + 成员数角标，
 *                available/joined/busy 任一成立才显示。点它折叠/展开 VoiceBar。
 *   VoiceBar     顶栏下方的可变面板：
 *     · 已加入/接通中  → 通话控制条（静音、状态、离开、可折叠成员列表）
 *     · 未加入有成员    → 自动展开的成员预览（头像堆叠 + 列表 + 加入按钮），可折叠
 *     · 未加入没成员    → 不显示（pill 点出来只有一行加入按钮）
 *
 * 两个组件共享 VoiceProvider 挂的同一个 VoiceManager（voiceSession.attach 按房间缓存），
 * 面板不随 ChatScreen 卸载销毁语音——退到房间列表/后台语音继续跑。
 */

type VoiceContextValue = {
  voice: VoiceState;
  manager: ReturnType<typeof voiceSession.attach>;
  /** 未加入时的成员预览是否折叠；已加入时控制条恒可见，此状态不影响 */
  collapsed: boolean;
  toggleCollapsed: () => void;
  /** 已加入时成员列表是否折叠 */
  membersCollapsed: boolean;
  toggleMembersCollapsed: () => void;
  toggleMicrophone: () => Promise<void>;
  permissionDenied: boolean;
};

const VoiceContext = createContext<VoiceContextValue | null>(null);

export function VoiceProvider({
  room,
  enabled,
  children,
}: {
  room: string;
  /** 中继模式没有语音，整个 context 空转，子组件全部不渲染 */
  enabled: boolean;
  children: ReactNode;
}) {
  // status 进 effect 依赖：文字聊天连上之前 source 是空串，attach 会拿到空 base；
  // 上线事件触发重 attach，session 发现 base 变了会重建 manager
  const status = useSyncExternalStore(chatStore.subscribe, () => chatStore.getState().status);
  const managerRef = useRef(enabled ? voiceSession.attach(room) : null);
  const [voice, setVoice] = useState<VoiceState | null>(() => managerRef.current?.getState() ?? null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  // 默认折叠：空房间不显示面板，点 pill 展开；有人进语音时由下面的 effect 自动展开
  const [collapsed, setCollapsed] = useState(true);
  const [membersCollapsed, setMembersCollapsed] = useState(false);
  const prevMemberCount = useRef(0);

  useEffect(() => {
    if (!enabled) {
      managerRef.current = null;
      setVoice(null);
      return;
    }
    const manager = voiceSession.attach(room);
    managerRef.current = manager;
    setVoice(manager.getState());
    setPermissionDenied(false);
    const unsubscribe = manager.subscribe(setVoice);
    // 可用性按房间探测：没开放的房间（服务端 VOICE_ALLOWED_ROOMS 之外）整块不显示
    void manager.discover();
    return unsubscribe;
  }, [room, status, enabled]);

  // 从没有成员到有人进语音：预览条自动展开（可以点 pill 再折起来）
  useEffect(() => {
    const count = voice?.members.length ?? 0;
    if (count > 0 && prevMemberCount.current === 0) setCollapsed(false);
    prevMemberCount.current = count;
  }, [voice?.members.length]);

  const toggleMicrophone = useCallback(async () => {
    const manager = managerRef.current;
    if (!manager || !voice) return;
    if (voice.microphone) {
      await manager.microphone();
      return;
    }
    const granted = await requestMicrophonePermission();
    if (!granted) {
      setPermissionDenied(true);
      return;
    }
    setPermissionDenied(false);
    await manager.microphone();
  }, [voice]);

  if (!enabled || !managerRef.current || !voice) {
    return <>{children}</>;
  }

  const value: VoiceContextValue = {
    voice,
    manager: managerRef.current,
    collapsed,
    toggleCollapsed: () => setCollapsed((c) => !c),
    membersCollapsed,
    toggleMembersCollapsed: () => setMembersCollapsed((c) => !c),
    toggleMicrophone,
    permissionDenied,
  };
  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>;
}

function useVoice(): VoiceContextValue | null {
  return useContext(VoiceContext);
}

/** 上游 voice-ui.js 视为「常态」的消息；之外的 message 都算需要注意。 */
const NORMAL_MESSAGES = ['', '已加入 · 麦克风已关闭', '麦克风已开启', '正在启用麦克风……', '正在加入语音会话……'];

function attention(voice: VoiceState): boolean {
  return !!(voice.recoveryNeeded || (voice.message && !NORMAL_MESSAGES.includes(voice.message)));
}

/** 聊天头部右上角的语音 pill。 */
export function VoiceToggle() {
  const ctx = useVoice();
  if (!ctx) return null;
  const { voice, toggleCollapsed } = ctx;
  if (!voice.available && !voice.joined && !voice.busy) return null;

  const needsAttention = attention(voice);
  const label = needsAttention
    ? '需要操作'
    : voice.busy
      ? '接通中'
      : voice.joined
        ? voice.microphone
          ? '语音会话中'
          : '仅收听模式'
        : '语音';
  const count = voice.members.length;

  return (
    <Pressable
      style={[styles.toggle, voice.joined && styles.toggleJoined, needsAttention && styles.toggleAttention]}
      onPress={toggleCollapsed}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <HeadsetIcon size={14} color={rgb(voice.joined ? color.accentHover : color.fgMuted)} />
      <Text style={[styles.toggleLabel, voice.joined && styles.toggleLabelJoined]} numberOfLines={1}>
        {label}
      </Text>
      {count > 0 ? (
        <View style={styles.toggleCount}>
          <Text style={styles.toggleCountText}>{count}</Text>
        </View>
      ) : null}
      {needsAttention ? <View style={styles.toggleDot} /> : null}
    </Pressable>
  );
}

/** 成员行的头像圆：亮色底 + 深色首字母，配色和哈希都照上游 memberAvatar。 */
function MemberAvatar({ name, size = 24 }: { name: string; size?: number }) {
  const index = identityIndex(name);
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: rgb(identity[index]) }]}>
      <Text style={[styles.avatarText, { color: rgb(identityInk[index]), fontSize: size * 0.44 }]}>
        {Array.from(name)[0]?.toUpperCase() ?? '?'}
      </Text>
    </View>
  );
}

function memberMicLabel(member: VoiceMember, self: boolean, selfMic: boolean): string {
  const open = self ? selfMic : (member.microphone ?? member.publishing);
  return open ? '麦克风已开启' : '仅收听模式';
}

/** 顶栏下方的语音面板：未加入是成员预览条，已加入是通话控制条。 */
export function VoiceBar() {
  const ctx = useVoice();
  if (!ctx) return null;
  const { voice, manager, collapsed, toggleCollapsed, membersCollapsed, toggleMembersCollapsed, toggleMicrophone, permissionDenied } =
    ctx;

  if (voice.joined || voice.busy) {
    return (
      <View style={styles.bar}>
        <View style={styles.barRow}>
          <Pressable
            style={[styles.chip, voice.microphone && styles.chipActive]}
            onPress={() => void toggleMicrophone()}
            accessibilityRole="button"
          >
            {voice.microphone ? (
              <MicIcon size={13} color={rgb(color.fg)} />
            ) : (
              <MicOffIcon size={13} color={rgb(color.fgMuted)} />
            )}
            <Text style={styles.chipText}>{voice.microphone ? '麦克风：开' : '已静音'}</Text>
          </Pressable>
          <Text style={styles.barStatus} numberOfLines={1}>
            {permissionDenied ? '未获得麦克风权限，你仍可以收听。' : voice.message || (voice.joined ? '已接通' : '正在接通……')}
          </Text>
          {voice.recoveryNeeded ? (
            <Pressable style={styles.chip} onPress={() => manager.recover()} accessibilityRole="button">
              <Text style={styles.chipText}>恢复连接</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => void manager.leave()} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.leave}>{voice.busy && !voice.joined ? '取消' : '离开'}</Text>
          </Pressable>
        </View>
        <Pressable style={styles.membersHeader} onPress={toggleMembersCollapsed} accessibilityRole="button">
          <Text style={styles.membersTitle}>{voice.members.length} 人</Text>
          <Text style={styles.membersChevron}>{membersCollapsed ? '▸' : '▾'}</Text>
        </Pressable>
        {membersCollapsed ? null : (
          <View style={styles.members}>
            {voice.members.map((member) => {
              const self = member.memberId === manager.selfMemberId;
              return (
                <View key={member.memberId} style={styles.memberRow}>
                  <MemberAvatar name={member.user.displayName} />
                  <Text style={styles.memberName} numberOfLines={1}>
                    {member.user.displayName}
                    {self ? '（您）' : ''}
                  </Text>
                  <Text style={[styles.memberMic, !member.microphone && styles.memberMicOff]}>
                    {memberMicLabel(member, self, voice.microphone)}
                  </Text>
                </View>
              );
            })}
          </View>
        )}
      </View>
    );
  }

  // 未加入：有人时展开成成员预览，没人时折叠态不显示；pill 点出来只有一行加入
  if (collapsed && voice.members.length === 0) return null;
  if (collapsed) {
    return (
      <Pressable style={styles.bar} onPress={toggleCollapsed} accessibilityRole="button">
        <View style={styles.avatarStack}>
          {voice.members.slice(0, 4).map((member, index) => (
            <View key={member.memberId} style={{ marginLeft: index === 0 ? 0 : -8 }}>
              <MemberAvatar name={member.user.displayName} size={20} />
            </View>
          ))}
        </View>
        <Text style={styles.previewCount}>{voice.members.length} 人在语音</Text>
        <Text style={styles.membersChevron}>▸</Text>
      </Pressable>
    );
  }

  return (
    <View style={styles.bar}>
      <View style={styles.barRow}>
        <Text style={styles.previewCount}>{voice.members.length > 0 ? `${voice.members.length} 人在语音` : '语音频道'}</Text>
        <Pressable
          style={[styles.chip, styles.joinChip, voice.busy && styles.chipDisabled]}
          disabled={voice.busy}
          onPress={() => void manager.join()}
          accessibilityRole="button"
        >
          <Text style={[styles.chipText, styles.joinChipText]}>{voice.busy ? '正在加入…' : '加入语音'}</Text>
        </Pressable>
        {voice.members.length > 0 ? (
          <Pressable onPress={toggleCollapsed} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.membersChevron}>▾</Text>
          </Pressable>
        ) : null}
      </View>
      {voice.members.length > 0 ? (
        <View style={styles.members}>
          {voice.members.map((member) => (
            <View key={member.memberId} style={styles.memberRow}>
              <MemberAvatar name={member.user.displayName} />
              <Text style={styles.memberName} numberOfLines={1}>
                {member.user.displayName}
              </Text>
              <Text style={[styles.memberMic, !member.microphone && styles.memberMicOff]}>
                {memberMicLabel(member, false, false)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.md,
    backgroundColor: rgb(color.surfaceCard),
  },
  toggleJoined: { backgroundColor: rgb(color.accentDeep) },
  toggleAttention: { borderWidth: 1, borderColor: rgb(color.warning) },
  toggleLabel: { color: rgb(color.fgMuted), fontSize: text.label },
  toggleLabelJoined: { color: rgb(color.fg) },
  toggleCount: {
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    backgroundColor: rgb(color.accent),
  },
  toggleCountText: { color: rgb(color.fg), fontSize: text.micro, fontWeight: '600' },
  toggleDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: rgb(color.warning) },
  bar: {
    gap: space.xs,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: rgb(color.surface),
    borderBottomWidth: 1,
    borderBottomColor: rgb(color.divider),
  },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  barStatus: { flex: 1, color: rgb(color.fgSubtle), fontSize: text.meta },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: rgb(color.surfaceCard),
  },
  chipActive: { backgroundColor: rgb(color.accentDeep) },
  chipDisabled: { opacity: 0.5 },
  chipText: { color: rgb(color.fg), fontSize: text.label },
  joinChip: { marginLeft: 'auto', backgroundColor: rgb(color.accent) },
  joinChipText: { color: rgb(color.fg), fontWeight: '600' },
  leave: { color: rgb(color.danger), fontSize: text.label },
  membersHeader: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  membersTitle: { color: rgb(color.fgSubtle), fontSize: text.meta },
  membersChevron: { color: rgb(color.fgSubtle), fontSize: text.meta },
  members: { gap: 4 },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  memberName: { flex: 1, color: rgb(color.fgMuted), fontSize: text.label },
  memberMic: { color: rgb(color.fgSubtle), fontSize: text.meta },
  memberMicOff: { color: rgb(color.warning) },
  avatar: { alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontWeight: '700' },
  avatarStack: { flexDirection: 'row', alignItems: 'center' },
  previewCount: { flex: 1, color: rgb(color.fgMuted), fontSize: text.label },
});
