/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { requestMicrophonePermission } from '../voice/adapter';
import type { VoiceState } from '../voice/manager.ts';
import { voiceSession } from '../net/client';
import { chatStore } from '../store';
import { color, radius, rgb, space, text } from './theme';

/**
 * 语音频道面板：挂在聊天输入区上方。
 *
 * 只负责把 VoiceManager 的状态画出来、把点击递进去；协议和重试都在 manager 里。
 * 面板不随 ChatScreen 卸载销毁语音——退到房间列表/后台，语音继续跑
 * （membership 有 20s 心跳 + 90s 过期，服务端 alarm 兜底清理）。
 */
export function VoicePanel({ room }: { room: string }) {
  // status 进 effect 依赖：文字聊天连上之前 source 是空串，attach 会拿到空 base；
  // 上线事件触发重 attach，session 发现 base 变了会重建 manager
  const status = useSyncExternalStore(chatStore.subscribe, () => chatStore.getState().status);
  const managerRef = useRef(voiceSession.attach(room));
  const [voice, setVoice] = useState<VoiceState>(() => managerRef.current.getState());
  const [permissionDenied, setPermissionDenied] = useState(false);

  useEffect(() => {
    const manager = voiceSession.attach(room);
    managerRef.current = manager;
    setVoice(manager.getState());
    setPermissionDenied(false);
    const unsubscribe = manager.subscribe(setVoice);
    // 可用性按房间探测：没开放的房间（服务端 VOICE_ALLOWED_ROOMS 之外）整块不显示
    void manager.discover();
    return unsubscribe;
  }, [room, status]);

  if (!voice.available && !voice.joined) return null;

  const manager = managerRef.current;

  const toggleMicrophone = async () => {
    if (voice.microphone) {
      manager.microphone();
      return;
    }
    const granted = await requestMicrophonePermission();
    if (!granted) {
      setPermissionDenied(true);
      return;
    }
    setPermissionDenied(false);
    await manager.microphone();
  };

  return (
    <View style={styles.container}>
      {!voice.joined ? (
        <Pressable
          style={[styles.button, voice.busy && styles.buttonDisabled]}
          disabled={voice.busy}
          onPress={() => void manager.join()}
          accessibilityRole="button"
        >
          <Text style={styles.buttonText}>{voice.busy ? '正在加入…' : '加入语音'}</Text>
        </Pressable>
      ) : (
        <>
          <View style={styles.controls}>
            <Pressable
              style={[styles.button, voice.microphone && styles.buttonActive]}
              onPress={() => void toggleMicrophone()}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>{voice.microphone ? '麦克风：开' : '麦克风：关'}</Text>
            </Pressable>
            {voice.recoveryNeeded ? (
              <Pressable style={styles.button} onPress={() => manager.recover()} accessibilityRole="button">
                <Text style={styles.buttonText}>恢复连接</Text>
              </Pressable>
            ) : null}
            <Pressable
              style={[styles.button, styles.leaveButton]}
              onPress={() => void manager.leave()}
              accessibilityRole="button"
            >
              <Text style={[styles.buttonText, styles.leaveText]}>离开</Text>
            </Pressable>
          </View>
          {voice.members.length ? (
            <View style={styles.members}>
              {voice.members.map((member) => (
                <View key={member.memberId} style={styles.memberRow}>
                  <Text style={styles.memberName} numberOfLines={1}>
                    {member.user.displayName}
                  </Text>
                  <Text style={[styles.memberMic, !member.microphone && styles.memberMicOff]}>
                    {member.microphone ? '麦克风开' : '已静音'}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </>
      )}
      {permissionDenied ? <Text style={styles.message}>未获得麦克风权限，你仍可以收听。</Text> : null}
      {!permissionDenied && voice.message ? <Text style={styles.message}>{voice.message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: space.sm,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: rgb(color.surface),
    borderTopWidth: 1,
    borderTopColor: rgb(color.divider),
  },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  button: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: rgb(color.surfaceCard),
  },
  buttonActive: { backgroundColor: rgb(color.accentDeep) },
  buttonDisabled: { opacity: 0.5 },
  leaveButton: { marginLeft: 'auto' },
  buttonText: { color: rgb(color.fg), fontSize: text.meta },
  leaveText: { color: rgb(color.danger) },
  members: { gap: 2 },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  memberName: { flex: 1, color: rgb(color.fgMuted), fontSize: text.meta },
  memberMic: { color: rgb(color.fgSubtle), fontSize: 11 },
  memberMicOff: { color: rgb(color.warning) },
  message: { color: rgb(color.fgSubtle), fontSize: 11 },
});
