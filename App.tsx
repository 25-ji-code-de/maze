/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { type Settings, isConfigured, loadSettings, normalizeRoom, saveSettings } from './src/config';
import { chatClient, flushPendingReconnect } from './src/net/client';
import { ensureNotificationPermission, setAppActive } from './src/notify';
import * as nativeRelay from './modules/relay-service';
import { BrandWordmark } from './src/ui/Brand';
import { color, rgb } from './src/ui/theme';
import { ChatScreen } from './src/ui/ChatScreen';
import { RoomListScreen } from './src/ui/RoomListScreen';
import { SettingsScreen } from './src/ui/SettingsScreen';

/**
 * 支持两条深链：
 *   nightcordapp://room/<room>                       —— 打开（必要时加入）房间
 *   nightcordapp://setup?relay=&auth=&room=          —— 一次性写入设置
 *
 * Expo Go 里没有自定义 scheme，同一路径写成 `exp://<host>/--/setup?...` 即可。
 * setup 会把设备凭据带进 URL，只适合本机/局域网自用。
 */
type DeepLink = { room?: string; setup?: { relayUrl?: string; auth?: string; room?: string } };

function parseQuery(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    try {
      out[decodeURIComponent(pair.slice(0, index))] = decodeURIComponent(pair.slice(index + 1));
    } catch {
      /* 跳过非法编码 */
    }
  }
  return out;
}

function parseDeepLink(url: string | null | undefined): DeepLink {
  if (!url) return {};
  const normalized = url.replace(/^exp:\/\/[^/]+\/--\//, 'nightcordapp://');
  if (!normalized.startsWith('nightcordapp://')) return {};
  const [pathPart, queryPart = ''] = normalized.slice('nightcordapp://'.length).split('?');
  const [head, ...rest] = pathPart.split('/').filter(Boolean);

  if (head === 'room' && rest[0]) return { room: normalizeRoom(rest[0]) };
  if (head === 'setup') {
    const params = parseQuery(queryPart);
    return {
      setup: {
        relayUrl: params.relay || undefined,
        auth: params.auth || undefined,
        room: params.room ? normalizeRoom(params.room) : undefined,
      },
    };
  }
  return {};
}

type Screen = 'list' | 'chat' | 'settings';

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [screen, setScreen] = useState<Screen>('list');
  const settingsRef = useRef<Settings | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const persist = useCallback(async (next: Settings) => {
    setSettings(next);
    // 立即同步 ref，别等重渲染：init 流程在等通知权限回来时读的是这个 ref，
    // 慢一步就会被它用更旧的 settings 把深链刚连上的中继覆盖回直连。
    settingsRef.current = next;
    await saveSettings(next);
  }, []);

  /** 打开房间；未订阅时先让中继订阅（chatClient.addRoom 幂等）。 */
  const openRoom = useCallback(
    async (room: string) => {
      const current = settingsRef.current;
      if (!current) return;
      const rooms = current.rooms.includes(room) ? current.rooms : [...current.rooms, room];
      await persist({ ...current, room, rooms });
      await chatClient.addRoom(room);
      setScreen('chat');
    },
    [persist],
  );

  const linkConnected = useRef(false);

  const applySetup = useCallback(
    async (setup: NonNullable<DeepLink['setup']>) => {
      const current = settingsRef.current;
      if (!current) return;
      const room = setup.room ?? current.room;
      const rooms = current.rooms.includes(room) ? current.rooms : [...current.rooms, room];
      const next: Settings = {
        ...current,
        // 带了 relay 参数就是明确要切到中继模式；不带上游地址的话沿用当前模式
        mode: setup.relayUrl ? 'relay' : current.mode,
        relayUrl: setup.relayUrl ?? current.relayUrl,
        auth: setup.auth ?? current.auth,
        room,
        rooms,
      };
      await persist(next);
      chatClient.connect(next);
      linkConnected.current = true;
      setScreen('list');
    },
    [persist],
  );

  const applyRooms = useCallback(
    (rooms: string[]) => {
      const current = settingsRef.current;
      if (!current) return;
      const next = { ...current, rooms };
      settingsRef.current = next;
      setSettings(next);
      void saveSettings(next);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await loadSettings();
      if (cancelled) return;
      setSettings(loaded);
      await ensureNotificationPermission();
      if (cancelled) return;
      // 等权限的这几秒里 setup 深链可能已经写过设置并连上了：
      // 必须读最新的 settingsRef，用 stale 的 loaded 会把中继连接覆盖回直连。
      if (linkConnected.current) return;
      const latest = settingsRef.current ?? loaded;
      if (isConfigured(latest)) chatClient.connect(latest);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      setAppActive(next === 'active');
      // 登录/登出是在浏览器里完成的，回到前台才有条件拉起前台服务
      if (next === 'active') flushPendingReconnect();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as { room?: string } | null;
      if (data && typeof data.room === 'string') void openRoom(normalizeRoom(data.room));
    });
    return () => subscription.remove();
  }, [openRoom]);

  // 硬件返回键：从会话／设置回房间列表，而不是直接退出
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen === 'chat' || screen === 'settings') {
        setScreen('list');
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [screen]);

  const initialLinkHandled = useRef(false);

  useEffect(() => {
    if (!settings) return;

    const handle = (url: string | null | undefined) => {
      if (!url) return;
      // SEKAI Pass 的包名深链回调：转交原生登录流程，别按房间/设置深链解析。
      // 冷启动走 getInitialURL、热启动走 url 事件，都会到这里。
      if (url.startsWith('uk.nightcord.mobile://')) {
        nativeRelay.deliverLoginCallback(parseQuery(url.slice(url.indexOf('?') + 1) || ''));
        return;
      }
      const link = parseDeepLink(url);
      if (link.setup) void applySetup(link.setup);
      else if (link.room) void openRoom(link.room);
    };

    if (!initialLinkHandled.current) {
      initialLinkHandled.current = true;
      void (async () => handle(await Linking.getInitialURL()))();
    }
    const subscription = Linking.addEventListener('url', (event) => handle(event.url));
    return () => subscription.remove();
  }, [settings, applySetup, openRoom]);

  if (!settings) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.loading}>
          <StatusBar style="light" />
          <BrandWordmark width={200} color={rgb(color.accent)} />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  const configured = isConfigured(settings);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
        <StatusBar style="light" />
        {!configured || screen === 'settings' ? (
          <SettingsScreen
            settings={settings}
            onDone={(next) => {
              setSettings(next);
              setScreen('list');
            }}
          />
        ) : screen === 'chat' ? (
          <ChatScreen
            settings={settings}
            onBack={() => setScreen('list')}
            onOpenSettings={() => setScreen('settings')}
          />
        ) : (
          <RoomListScreen
            settings={settings}
            onOpenRoom={(room) => void openRoom(room)}
            onOpenSettings={() => setScreen('settings')}
            onJoined={applyRooms}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: rgb(color.canvas) },
  loading: { flex: 1, backgroundColor: rgb(color.canvas), alignItems: 'center', justifyContent: 'center' },
});
