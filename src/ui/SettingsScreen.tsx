/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 设置分两层：根页只做导航（一行一个分组 + 当前值摘要），
 * 具体表单位于各二级页。这样加一个新分组不会再把根页撑长。
 *
 * 两种生效方式，按「要不要重连」分：
 *   - 外观（配色/原始正文）：立即落盘并生效；
 *   - 连接、账号、通知：改的是连接时带进客户端的值，攒成草稿，
 *     由二级页底部的「保存并重连」一次提交。
 */

import { useEffect, useState } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  DEFAULT_UPSTREAM_ORIGIN,
  NAME_MAX_LENGTH,
  PALETTE_IDS,
  type ConnectionMode,
  type PaletteId,
  type Settings,
  isConfigured,
  normalizeRoom,
  parseAuth,
  randomGuestName,
  saveSettings,
} from '../config';
import { chatClient, requestReconnect } from '../net/client';
import * as sekaiPass from '../net/sekai-pass';
import { ensureNotificationPermission, notifyMessage } from '../notify';
import { alpha, color, radius, rgb, setPalette, useStyles } from './theme';

const MODES: ReadonlyArray<{ value: ConnectionMode; label: string }> = [
  { value: 'direct', label: '直连官方' },
  { value: 'relay', label: '自建中继' },
];

const PALETTE_LABELS: Record<PaletteId, string> = {
  'gray-purple': '灰紫',
  indigo: '靛蓝',
  'plum-orchid': '兰紫',
};

/** 二级页；'root' 是导航根页。 */
type Page = 'root' | 'connection' | 'notifications' | 'appearance' | 'developer';

const PAGE_TITLES: Record<Exclude<Page, 'root'>, string> = {
  connection: '连接与账号',
  notifications: '通知',
  appearance: '外观',
  developer: '开发设置',
};

function createStyles() {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: rgb(color.canvas) },
    content: { padding: 20, gap: 8, paddingBottom: 32 },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { color: rgb(color.fg), fontSize: 20, fontWeight: '700' },
    subTitle: { color: rgb(color.fg), fontSize: 15, fontWeight: '600' },
    back: { color: rgb(color.accent), fontSize: 14 },
    headerSpacer: { width: 56 },

    /** 根页导航行 */
    group: { marginTop: 12, gap: 8 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: rgb(color.surfaceCard),
      borderRadius: radius.lg,
      paddingHorizontal: 14,
      paddingVertical: 13,
    },
    rowMain: { flex: 1, gap: 2 },
    rowTitle: { color: rgb(color.fg), fontSize: 14 },
    rowSubtitle: { color: rgb(color.fgSubtle), fontSize: 12 },
    chevron: { color: rgb(color.fgSubtle), fontSize: 18 },

    /** 二级页表单 */
    section: { marginTop: 18, marginBottom: 4, paddingBottom: 4, borderBottomWidth: 1, borderBottomColor: rgb(color.divider) },
    sectionTitle: { color: rgb(color.fg), fontSize: 14, fontWeight: '600' },
    devButton: {
      marginTop: 12,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: rgb(color.lineStrong, alpha.lineStrong),
      paddingVertical: 11,
      alignItems: 'center',
    },
    devText: { color: rgb(color.fgMuted), fontSize: 13 },
    infoRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 16, paddingVertical: 6 },
    infoLabel: { color: rgb(color.fgMuted), fontSize: 13 },
    infoValue: { flexShrink: 1, color: rgb(color.fg), fontSize: 13, textAlign: 'right' },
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
    authRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: rgb(color.surfaceSunken),
      borderRadius: radius.md,
      paddingHorizontal: 12,
      paddingVertical: 12,
    },
    authName: { flexShrink: 1, color: rgb(color.fg), fontSize: 14 },
    authAction: { color: rgb(color.accent), fontSize: 13 },
    authButton: {
      backgroundColor: rgb(color.accentFill),
      borderRadius: radius.md,
      paddingVertical: 12,
      alignItems: 'center',
    },
    authButtonDisabled: { opacity: 0.5 },
    authButtonText: { color: rgb(color.fgOnAccent), fontWeight: '600', fontSize: 14 },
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
}

function NavRow({
  title,
  subtitle,
  onPress,
}: {
  title: string;
  subtitle: string;
  onPress: () => void;
}) {
  const styles = useStyles(createStyles);
  return (
    <Pressable style={styles.row} onPress={onPress}>
      <View style={styles.rowMain}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowSubtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

export function SettingsScreen({
  settings,
  onDone,
  onPersist,
}: {
  settings: Settings;
  onDone: (next: Settings) => void;
  /** 外观类改动即时落盘并同步 App state（不离页、不重连） */
  onPersist?: (next: Settings) => void;
}) {
  const styles = useStyles(createStyles);
  const [page, setPage] = useState<Page>('root');
  const [draft, setDraft] = useState<Settings>(settings);
  const [error, setError] = useState('');
  const [auth, setAuth] = useState<sekaiPass.AuthState>(() => sekaiPass.current());
  const [authBusy, setAuthBusy] = useState(false);
  /** 开发页动作的结果提示（测试通知是否真的排上了） */
  const [devStatus, setDevStatus] = useState('');
  const canLogin = sekaiPass.isSupported();

  useEffect(() => sekaiPass.subscribe(setAuth), []);

  /** 回车/返回根页：丢掉本页未保存的草稿，避免串到别的页里被一起提交。 */
  const backToRoot = () => {
    setDraft(settings);
    setError('');
    setDevStatus('');
    setPage('root');
  };

  const openPage = (next: Exclude<Page, 'root'>) => {
    setDraft(settings);
    setError('');
    setDevStatus('');
    setPage(next);
  };

  // 二级页吞掉硬件返回键，先回根页而不是直接退回房间列表。
  // App.tsx 的监听先注册，RN 按「后注册先调用」分派，这里能拿到优先权。
  useEffect(() => {
    if (page === 'root') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      backToRoot();
      return true;
    });
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, settings]);

  const signIn = async () => {
    setError('');
    setAuthBusy(true);
    try {
      setAuth(await sekaiPass.login());
      // 换了身份就得重连：房间里的名字和后端判定的 self 都跟着变。
      // 登录是在浏览器里完成的，回来时 App 还在后台，所以交给 requestReconnect 判断时机。
      requestReconnect(settings);
    } catch (failure) {
      setError(String(failure instanceof Error ? failure.message : failure));
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = async () => {
    setAuthBusy(true);
    try {
      setAuth(await sekaiPass.logout());
      requestReconnect(settings);
    } finally {
      setAuthBusy(false);
    }
  };

  const update = (patch: Partial<Settings>) => setDraft((prev) => ({ ...prev, ...patch }));

  /** 外观类：改完立刻存，不等「保存并重连」。
   *  只把 palette/showRaw 合进已保存的 settings，避免未校验的连接草稿被写盘。 */
  const applyDisplay = (patch: Partial<Settings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    const persisted: Settings = {
      ...settings,
      palette: next.palette,
      showRaw: next.showRaw,
    };
    void saveSettings(persisted);
    if (patch.palette) setPalette(patch.palette);
    onPersist?.(persisted);
  };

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
    setPalette(next.palette);
    if (next.notifications) await ensureNotificationPermission();
    chatClient.connect(next);
    onDone(next);
  };

  const authBad = parseAuth(draft.auth) === null && draft.auth.length > 0;
  const direct = draft.mode === 'direct';

  const sendTestNotification = async () => {
    const granted = await ensureNotificationPermission();
    if (!granted) {
      setDevStatus('没有通知权限，先去系统设置里打开');
      return;
    }
    const sent = await notifyMessage(
      {
        room: draft.room,
        seq: 0,
        sender: '本地测试',
        body: '这是一条来自 App 的测试通知',
      },
      // 原生前台服务活着时默认由它发、JS 闭嘴；手动测试要绕过这道抑制
      { force: true },
    );
    setDevStatus(sent ? '已调度一条本地通知' : '调度失败，检查通知权限');
  };

  const connectionSummary = direct
    ? auth.authenticated
      ? `直连官方 · ${auth.displayName || '已登录'}`
      : `直连官方 · 访客${draft.name ? ` ${draft.name}` : ''}`
    : `自建中继 · ${draft.relayUrl ? '已配置' : '未配置'}`;

  const notificationSummary = !draft.notifications
    ? '已关闭'
    : draft.notifyMode === 'mention'
      ? '仅 @我'
      : '全部消息';

  const appearanceSummary = `${PALETTE_LABELS[draft.palette]}${draft.showRaw ? ' · 原始正文' : ''}`;

  const footer =
    direct
      ? '上游每条消息都会整段重放最近 100 条，重连不会丢记录，也靠内容去重。'
      : '上游历史由中继影子库提供，中继停机期间的空白无法补回。';

  if (page === 'root') {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>设置</Text>
          <Pressable onPress={() => onDone(settings)} hitSlop={12}>
            <Text style={styles.back}>返回</Text>
          </Pressable>
        </View>

        <View style={styles.group}>
          <NavRow
            title="连接与账号"
            subtitle={connectionSummary}
            onPress={() => openPage('connection')}
          />
          <NavRow
            title="通知"
            subtitle={notificationSummary}
            onPress={() => openPage('notifications')}
          />
          <NavRow
            title="外观"
            subtitle={appearanceSummary}
            onPress={() => openPage('appearance')}
          />
          {__DEV__ ? (
            <NavRow
              title="开发设置"
              subtitle="测试通知 · 诊断信息"
              onPress={() => openPage('developer')}
            />
          ) : null}
        </View>

        <Text style={styles.footnote}>{footer}</Text>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Pressable onPress={backToRoot} hitSlop={12}>
          <Text style={styles.back}>‹ 设置</Text>
        </Pressable>
        <Text style={styles.subTitle}>{PAGE_TITLES[page]}</Text>
        <View style={styles.headerSpacer} />
      </View>

      {page === 'connection' ? (
        <>
          <View style={styles.modeRow}>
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
                  <Text style={[styles.modeText, draft.mode === value && styles.modeTextActive]}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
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

              <Text style={styles.label}>SEKAI Pass</Text>
              {auth.authenticated ? (
                <View style={styles.authRow}>
                  <Text style={styles.authName} numberOfLines={1}>
                    {auth.displayName || '已登录'}
                  </Text>
                  <Pressable onPress={signOut} disabled={authBusy} hitSlop={8}>
                    <Text style={styles.authAction}>{authBusy ? '处理中…' : '登出'}</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  style={[styles.authButton, !canLogin && styles.authButtonDisabled]}
                  onPress={signIn}
                  disabled={!canLogin || authBusy}
                >
                  <Text style={styles.authButtonText}>
                    {authBusy ? '等待浏览器完成授权…' : '用 SEKAI Pass 登录'}
                  </Text>
                </Pressable>
              )}
              <Text style={styles.hint}>
                {!canLogin
                  ? '当前环境没有原生模块（Expo Go），只能用访客身份。'
                  : auth.authenticated
                    ? '已用账号身份连上游：房间里显示账号名，token 由原生层在后台自动续期。'
                    : '不登录就以访客身份进房间，用下面的昵称。登录后会打开系统浏览器授权一次。'}
              </Text>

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

          {error ? <Text style={styles.hintBad}>{error}</Text> : null}

          <Pressable style={styles.save} onPress={save}>
            <Text style={styles.saveText}>保存并重连</Text>
          </Pressable>
        </>
      ) : null}

      {page === 'notifications' ? (
        <>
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
          <Text style={styles.hint}>
            通知过滤在连接建立时带进客户端，改完需要保存并重连才生效；原生前台服务弹出的通知暂不参与过滤。
          </Text>

          {error ? <Text style={styles.hintBad}>{error}</Text> : null}

          <Pressable style={styles.save} onPress={save}>
            <Text style={styles.saveText}>保存并重连</Text>
          </Pressable>
        </>
      ) : null}

      {page === 'appearance' ? (
        <>
          <Text style={styles.label}>配色</Text>
          <View style={styles.modeGroup}>
            {PALETTE_IDS.map((id) => (
              <Pressable
                key={id}
                style={[styles.modeButton, draft.palette === id && styles.modeActive]}
                onPress={() => applyDisplay({ palette: id })}
              >
                <Text style={[styles.modeText, draft.palette === id && styles.modeTextActive]}>
                  {PALETTE_LABELS[id]}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.hint}>对齐上游「外观与布局」；改动立即生效并保存。</Text>

          <View style={styles.switchRow}>
            <Text style={styles.label}>原始消息</Text>
            <Switch
              value={draft.showRaw}
              onValueChange={(value) => applyDisplay({ showRaw: value })}
              trackColor={{ true: rgb(color.accentDeep), false: rgb(color.surfaceSunken) }}
              thumbColor={rgb(color.accent)}
            />
          </View>
          <Text style={styles.hint}>开启后消息列表直接显示 SEKAI 原文，便于调试。</Text>
        </>
      ) : null}

      {page === 'developer' ? (
        <>
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>动作</Text>
          </View>

          <Pressable style={styles.devButton} onPress={() => void sendTestNotification()}>
            <Text style={styles.devText}>发送测试通知</Text>
          </Pressable>

          <Pressable style={styles.devButton} onPress={() => requestReconnect(settings)}>
            <Text style={styles.devText}>强制重连房间</Text>
          </Pressable>

          {devStatus ? <Text style={styles.hint}>{devStatus}</Text> : null}

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>诊断信息</Text>
          </View>

          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>连接方式</Text>
            <Text style={styles.infoValue}>{direct ? '直连官方' : '自建中继'}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>地址</Text>
            <Text style={styles.infoValue} numberOfLines={1}>
              {direct ? draft.upstreamOrigin : draft.relayUrl}
            </Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>身份</Text>
            <Text style={styles.infoValue} numberOfLines={1}>
              {direct
                ? auth.authenticated
                  ? `SEKAI Pass · ${auth.displayName || '已登录'}`
                  : `访客 · ${draft.name || '未命名'}`
                : '中继设备'}
            </Text>
          </View>

          <Text style={styles.footnote}>仅开发版可见；正式包里这些入口不会出现。</Text>
        </>
      ) : null}
    </ScrollView>
  );
}
