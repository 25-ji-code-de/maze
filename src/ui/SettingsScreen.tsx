/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { type Settings, isConfigured, normalizeRoom, parseAuth, saveSettings } from '../config';
import { ensureNotificationPermission, notifyMessage } from '../notify';
import { relayClient } from '../net/relay-ws';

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
    const next: Settings = { ...draft, room, rooms };
    if (!isConfigured(next)) {
      setError('中继地址要以 ws:// 或 wss:// 开头，设备凭据形如 deviceId:token');
      return;
    }
    await saveSettings(next);
    if (next.notifications) await ensureNotificationPermission();
    relayClient.connect(next);
    onDone(next);
  };

  const authValid = parseAuth(draft.auth) !== null;
  const authBad = !authValid && draft.auth.length > 0;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>连接</Text>
        <Pressable onPress={() => onDone(draft)} hitSlop={12}>
          <Text style={styles.back}>返回</Text>
        </Pressable>
      </View>

      <Text style={styles.label}>中继地址</Text>
      <TextInput
        style={styles.input}
        value={draft.relayUrl}
        onChangeText={(value) => update({ relayUrl: value.trim() })}
        placeholder="wss://relay.example.com/v1/ws"
        placeholderTextColor="#6f6786"
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Text style={styles.label}>设备凭据</Text>
      <TextInput
        style={[styles.input, authBad && styles.inputBad]}
        value={draft.auth}
        onChangeText={(value) => update({ auth: value.trim() })}
        placeholder="deviceId:token（由 relay 的 register.mjs 生成）"
        placeholderTextColor="#6f6786"
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
      />
      {authBad ? (
        <Text style={styles.hintBad}>凭据要包含一个冒号：deviceId:token</Text>
      ) : null}

      <Text style={styles.label}>默认房间</Text>
      <TextInput
        style={styles.input}
        value={draft.room}
        onChangeText={(value) => update({ room: value })}
        placeholder="nightcord-default"
        placeholderTextColor="#6f6786"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Text style={styles.hint}>
        私聊房是 64 位 hex，等同于密钥；中继是公共 demo 的转发层，别往里面放敏感内容。
      </Text>

      <View style={styles.switchRow}>
        <Text style={styles.label}>消息通知</Text>
        <Switch
          value={draft.notifications}
          onValueChange={(value) => update({ notifications: value })}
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
        v1 的通知依赖 App 进程存活；常驻前台服务尚未接入（计划中的 M4）。
        上游历史由中继影子库提供，中继停机期间的空白无法补回。
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1b1726' },
  content: { padding: 20, gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: '#f2edff', fontSize: 20, fontWeight: '700', marginBottom: 8 },
  back: { color: '#9d7fe8', fontSize: 14, marginBottom: 8 },
  devButton: {
    marginTop: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#4a4162',
    paddingVertical: 11,
    alignItems: 'center',
  },
  devText: { color: '#a79bbd', fontSize: 13 },
  label: { color: '#a79bbd', fontSize: 13, marginTop: 8 },
  input: {
    color: '#f2edff',
    backgroundColor: '#241f33',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  inputBad: { borderWidth: 1, borderColor: '#c0566a' },
  hint: { color: '#7c7391', fontSize: 12, lineHeight: 17 },
  hintBad: { color: '#e08a9b', fontSize: 12 },
  modeRow: { marginTop: 12, gap: 8 },
  modeGroup: { flexDirection: 'row', gap: 8 },
  modeButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#241f33',
    alignItems: 'center',
  },
  modeActive: { backgroundColor: '#7c6fac' },
  modeText: { color: '#a79bbd', fontSize: 13 },
  modeTextActive: { color: '#ffffff', fontWeight: '600' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  save: {
    marginTop: 20,
    backgroundColor: '#7c6fac',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
  },
  saveText: { color: '#ffffff', fontWeight: '600', fontSize: 15 },
  footnote: { color: '#6f6786', fontSize: 11, lineHeight: 16, marginTop: 18 },
});
