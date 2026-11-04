/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, Text } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { type Settings, isConfigured, loadSettings, normalizeRoom, saveSettings } from './src/config';
import { relayClient } from './src/net/relay-ws';
import { ensureNotificationPermission, setAppActive } from './src/notify';
import { ChatScreen } from './src/ui/ChatScreen';
import { SettingsScreen } from './src/ui/SettingsScreen';

/**
 * 支持两条深链：
 *   nightcordapp://room/<room>                       —— 切房间（通知点开也用它）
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
  const segments = pathPart.split('/').filter(Boolean);
  const [head, ...rest] = segments;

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

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [editing, setEditing] = useState(false);
  const settingsRef = useRef<Settings | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const applySetup = useCallback(async (setup: NonNullable<DeepLink['setup']>) => {
    const current = settingsRef.current;
    if (!current) return;
    const next: Settings = {
      ...current,
      relayUrl: setup.relayUrl ?? current.relayUrl,
      auth: setup.auth ?? current.auth,
      room: setup.room ?? current.room,
    };
    setSettings(next);
    await saveSettings(next);
    relayClient.connect(next);
    setEditing(false);
  }, []);

  const switchRoom = useCallback((room: string) => {
    const current = settingsRef.current;
    if (!current || current.room === room) return;
    const next: Settings = { ...current, room };
    setSettings(next);
    void saveSettings(next);
    relayClient.connect(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await loadSettings();
      if (cancelled) return;
      setSettings(loaded);
      await ensureNotificationPermission();
      if (isConfigured(loaded)) relayClient.connect(loaded);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      setAppActive(next === 'active');
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as { room?: string } | null;
      if (data && typeof data.room === 'string') switchRoom(normalizeRoom(data.room));
    });
    return () => subscription.remove();
  }, [switchRoom]);

  const initialLinkHandled = useRef(false);

  useEffect(() => {
    // 必须等设置就位，否则 setup 深链会因为 settingsRef 为空而丢掉
    if (!settings) return;

    const handle = (url: string | null | undefined) => {
      const link = parseDeepLink(url);
      if (link.setup) void applySetup(link.setup);
      else if (link.room) switchRoom(link.room);
    };

    if (!initialLinkHandled.current) {
      initialLinkHandled.current = true;
      void (async () => handle(await Linking.getInitialURL()))();
    }
    const subscription = Linking.addEventListener('url', (event) => handle(event.url));
    return () => subscription.remove();
  }, [settings, applySetup, switchRoom]);

  if (!settings) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.loading}>
          <StatusBar style="light" />
          <Text style={styles.loadingText}>Nightcord</Text>
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  const configured = isConfigured(settings);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
        <StatusBar style="light" />
        {!configured || editing ? (
          <SettingsScreen
            settings={settings}
            onDone={(next) => {
              setSettings(next);
              setEditing(false);
            }}
          />
        ) : (
          <ChatScreen settings={settings} onOpenSettings={() => setEditing(true)} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1b1726' },
  loading: { flex: 1, backgroundColor: '#1b1726', alignItems: 'center', justifyContent: 'center' },
  loadingText: { color: '#9d7fe8', fontSize: 18, fontWeight: '600' },
});
