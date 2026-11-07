/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import {
  DEFAULT_UPSTREAM_ORIGIN,
  NAME_MAX_LENGTH,
  type ConnectionMode,
  type Settings,
  isConfigured,
  normalizeRoom,
  parseAuth,
  randomGuestName,
  saveSettings,
} from '../config';
import { chatClient } from '../net/client';
import { ensureNotificationPermission, notifyMessage } from '../notify';
import { alpha, color, radius, rgb } from './theme';

const MODES: ReadonlyArray<{ value: ConnectionMode; label: string }> = [
  { value: 'direct', label: '直连官方' },
  { value: 'relay', label: '自建中继' },
];

export function SettingsScreen({
  settings,
  onDone,
}: {
  settings: Settings;
  onDone: (next: Settings) => void;
}) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [error, setError] = useState('');

  const update = (patch: Partial<Settings>) => setDraft((prev) => ({ ...prev, ...patch }));

  const save = async () => {
    const room = normalizeRoom(draft.room);
    const rooms = draft.rooms.includes(room) ? draft.rooms : [...draft.rooms, room];
    const next: Settings = { ...draft, room, rooms, name: draft.name.trim() };
    if (!isConfigured(next)) {
      setError(
        next.mode === 'direct'
          ? `上游地址要以 wss:// 开头，昵称要 1–${NAME_MAX_LENGTH} 个字符`
          : '中继地址要以 ws:// 或 wss:// 开头，设备凭据形如 deviceId:token',
      );
      return;
    }
    await saveSettings(next);
    if (next.notifications) await ensureNotificationPermission();
    chatClient.connect(next);
    onDone(next);
  };

  const authBad = parseAuth(draft.auth) === null && draft.auth.length > 0;
  const direct = draft.mode === 'direct';

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>连接</Text>
        <Pressable onPress={() => onDone(draft)} hitSlop={12}>
          <Text style={styles.back}>返回</Text>
        </Pressable>
      </View>

      <View style={styles.modeGroup}>
        {MODES.map(({ value, label }) => (
          <Pressable
            key={value}
            style={[styles.modeButton, draft.mode === value && styles.modeActive]}
            onPress={() =>
              // 切到直连时补个默认昵称：老用户原本只有中继配置，昵称是空的
              update({
                mode: value,
                ...(value === 'direct' && !draft.name.trim() ? { name: randomGuestName() } : {}),
              })
            }
          >
            <Text style={[styles.modeText, draft.mode === value && styles.modeTextActive]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.hint}>
        {direct
          ? '直接连 chat.nightcord.de5.net，以访客身份进房间；不需要自己的服务器。'
          : '连你自己的 Shadow 中继，由它代表一个账号去上游，手机只跟中继说话。'}
      </Text>

      {direct ? (
        <>
          <Text style={styles.label}>上游地址</Text>
          <TextInput
            style={styles.input}
            value={draft.upstreamOrigin}
            onChangeText={(value) => update({ upstreamOrigin: value.trim() })}
            placeholder={DEFAULT_UPSTREAM_ORIGIN}
            placeholderTextColor={rgb(color.fgSubtle)}
            autoCapitalize="none"
            autoCorrect={false}
          />

          <Text style={styles.label}>昵称</Text>
          <TextInput
            style={styles.input}
            value={draft.name}
            onChangeText={(value) => update({ name: value })}
            placeholder="旅人0000"
            placeholderTextColor={rgb(color.fgSubtle)}
            maxLength={NAME_MAX_LENGTH}
          />
          <Text style={styles.hint}>
            访客身份由本机的访客凭据决定，昵称只是房间里显示的名字；最长 {NAME_MAX_LENGTH} 个字符。
          </Text>
        </>
      ) : (
        <>
          <Text style={styles.label}>中继地址</Text>
          <TextInput
            style={styles.input}
            value={draft.relayUrl}
            onChangeText={(value) => update({ relayUrl: value.trim() })}
            placeholder="wss://relay.example.com/v1/ws"
            placeholderTextColor={rgb(color.fgSubtle)}
            autoCapitalize="none"
            autoCorrect={false}
          />

          <Text style={styles.label}>设备凭据</Text>
          <TextInput
            style={[styles.input, authBad && styles.inputBad]}
            value={draft.auth}
            onChangeText={(value) => update({ auth: value.trim() })}
            placeholder="deviceId:token（由 relay 的 register.mjs 生成）"
            placeholderTextColor={rgb(color.fgSubtle)}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          {authBad ? <Text style={styles.hintBad}>凭据要包含一个冒号：deviceId:token</Text> : null}
        </>
      )}

      <Text style={styles.label}>默认房间</Text>
      <TextInput
        style={styles.input}
        value={draft.room}
        onChangeText={(value) => update({ room: value })}
        placeholder="nightcord-default"
        placeholderTextColor={rgb(color.fgSubtle)}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Text style={styles.hint}>
        私聊房是 64 位 hex，等同于密钥；房间内容是公开的，别往里放敏感内容。
      </Text>

      <View style={styles.switchRow}>
        <Text style={styles.label}>消息通知</Text>
        <Switch
          value={draft.notifications}
          onValueChange={(value) => update({ notifications: value })}
          trackColor={{ true: rgb(color.accentDeep), false: rgb(color.surfaceSunken) }}
          thumbColor={rgb(color.accent)}
        />
      </View>

      <View style={styles.modeRow}>
        <Text style={styles.label}>通知范围</Text>
        <View style={styles.modeGroup}>
          {(
            [
              ['all', '全部消息'],
              ['mention', '仅 @我'],
            ] as const
          ).map(([value, label]) => (
            <Pressable
              key={value}
              style={[styles.modeButton, draft.notifyMode === value && styles.modeActive]}
              onPress={() => update({ notifyMode: value })}
            >
              <Text
                style={[styles.modeText, draft.notifyMode === value && styles.modeTextActive]}
              >
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {error ? <Text style={styles.hintBad}>{error}</Text> : null}

      <Pressable style={styles.save} onPress={save}>
        <Text style={styles.saveText}>保存并重连</Text>
      </Pressable>

      {__DEV__ ? (
        <Pressable
          style={styles.devButton}
          onPress={() =>
            void notifyMessage({
              room: draft.room,
              seq: 0,
              sender: '本地测试',
              body: '这是一条来自 App 的测试通知',
            })
          }
        >
          <Text style={styles.devText}>发送测试通知（仅开发）</Text>
        </Pressable>
      ) : null}

      <Text style={styles.footnote}>
        {direct
          ? '上游每条消息都会整段重放最近 100 条，重连不会丢记录，也靠内容去重。'
          : '上游历史由中继影子库提供，中继停机期间的空白无法补回。'}
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: rgb(color.canvas) },
  content: { padding: 20, gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: rgb(color.fg), fontSize: 20, fontWeight: '700', marginBottom: 8 },
  back: { color: rgb(color.accent), fontSize: 14, marginBottom: 8 },
  devButton: {
    marginTop: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: rgb(color.lineStrong, alpha.lineStrong),
    paddingVertical: 11,
    alignItems: 'center',
  },
  devText: { color: rgb(color.fgMuted), fontSize: 13 },
  label: { color: rgb(color.fgMuted), fontSize: 13, marginTop: 8 },
  input: {
    color: rgb(color.fg),
    backgroundColor: rgb(color.surfaceSunken),
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  inputBad: { borderWidth: 1, borderColor: rgb(color.danger) },
  hint: { color: rgb(color.fgSubtle), fontSize: 12, lineHeight: 17 },
  hintBad: { color: rgb(color.danger), fontSize: 12 },
  modeRow: { marginTop: 12, gap: 8 },
  modeGroup: { flexDirection: 'row', gap: 8 },
  modeButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: rgb(color.surfaceSunken),
    alignItems: 'center',
  },
  modeActive: { backgroundColor: rgb(color.accentFill) },
  modeText: { color: rgb(color.fgMuted), fontSize: 13 },
  modeTextActive: { color: rgb(color.fgOnAccent), fontWeight: '600' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  save: {
    marginTop: 20,
    backgroundColor: rgb(color.accentFill),
    borderRadius: radius.md,
    paddingVertical: 13,
    alignItems: 'center',
  },
  saveText: { color: rgb(color.fgOnAccent), fontWeight: '600', fontSize: 15 },
  footnote: { color: rgb(color.fgSubtle), fontSize: 11, lineHeight: 16, marginTop: 18 },
});
