/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, SafeAreaView, StyleSheet, Text } from 'react-native';
import { type Settings, isConfigured, loadSettings, normalizeRoom, saveSettings } from './src/config';
import { relayClient } from './src/net/relay-ws';
import { ensureNotificationPermission, setAppActive } from './src/notify';
import { ChatScreen } from './src/ui/ChatScreen';
import { SettingsScreen } from './src/ui/SettingsScreen';

/** 通知点开与深链都走 `nightcordapp://room/<room>`。 */
function roomFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /nightcordapp:\/\/room\/([A-Za-z0-9_-]+)/.exec(url);
  return match ? normalizeRoom(match[1]) : null;
}

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [editing, setEditing] = useState(false);
  const settingsRef = useRef<Settings | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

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

  useEffect(() => {
    void (async () => {
      const initial = await Linking.getInitialURL();
      const room = roomFromUrl(initial);
      if (room) switchRoom(room);
    })();
    const subscription = Linking.addEventListener('url', (event) => {
      const room = roomFromUrl(event.url);
      if (room) switchRoom(room);
    });
    return () => subscription.remove();
  }, [switchRoom]);

  if (!settings) {
    return (
      <SafeAreaView style={styles.loading}>
        <StatusBar style="light" />
        <Text style={styles.loadingText}>Nightcord</Text>
      </SafeAreaView>
    );
  }

  const configured = isConfigured(settings);

  return (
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
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1b1726' },
  loading: { flex: 1, backgroundColor: '#1b1726', alignItems: 'center', justifyContent: 'center' },
  loadingText: { color: '#9d7fe8', fontSize: 18, fontWeight: '600' },
});
