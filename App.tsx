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
import { dmManager } from './src/net/dm/manager';
import { friendsManager } from './src/net/friends/manager';
import * as sekaiPass from './src/net/sekai-pass';
import { ensureNotificationPermission, setAppActive } from './src/notify';
import * as nativeRelay from './modules/relay-service';
import { BrandWordmark } from './src/ui/Brand';
import { ChatScreen } from './src/ui/ChatScreen';
import { DmThreadScreen } from './src/ui/DmThreadScreen';
import { MainScreen, type MainPane } from './src/ui/MainScreen';
import { ManagedRoomScreen } from './src/ui/ManagedRoomScreen';
import { lobbyManager } from './src/net/rooms/lobby';
import { managedRoom } from './src/net/rooms/session';
import { parseRoomTarget } from './src/net/rooms/types';
import { SettingsScreen } from './src/ui/SettingsScreen';
import { color, rgb, setPalette, useStyles } from './src/ui/theme';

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

  // 这里不能 normalizeRoom：它会把 r_ 用户房 id 里的下划线换成 -。
  // 合法性交给 parseRoomTarget 判断。
  if (head === 'room' && rest[0]) {
    try {
      return { room: decodeURIComponent(rest[0]) };
    } catch {
      return {};
    }
  }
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

/** 主界面之上的一层：会话页、私信线程、用户房、设置。关掉后回到三栏。 */
type Overlay = 'none' | 'chat' | 'dmThread' | 'managedRoom' | 'settings';

/** 打开中的私信线程（id + 对方展示名，避免线程页再去查列表） */
type DmThreadTarget = { id: string; peerName: string };

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [pane, setPane] = useState<MainPane>('rooms');
  const [overlay, setOverlay] = useState<Overlay>('none');
  const [chatRoom, setChatRoom] = useState('');
  const [dmThread, setDmThread] = useState<DmThreadTarget | null>(null);
  const [managedRoomId, setManagedRoomId] = useState('');
  const settingsRef = useRef<Settings | null>(null);
  const styles = useStyles(createStyles);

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
      setPane('rooms');
      setChatRoom(room);
      setOverlay('chat');
    },
    [persist],
  );

  const openManagedRoom = useCallback(
    (roomId: string) => {
      const current = settingsRef.current;
      if (current) managedRoom.configure(current);
      setPane('rooms');
      setManagedRoomId(roomId);
      setOverlay('managedRoom');
    },
    [],
  );

  /** 页头「＋」：房间名 / r_ 房间 id / 64hex 私密房 / 邀请链接。 */
  const enterTarget = useCallback(
    async (raw: string): Promise<string | null> => {
      const target = parseRoomTarget(raw);
      if (!target) {
        return '认不出这个房间：可以是频道名、r_ 开头的房间 id、64 位私密房 id，或邀请链接。';
      }
      if (target.kind === 'legacy') {
        await openRoom(target.id);
        return null;
      }
      try {
        if (target.secret) {
          await lobbyManager.preview(target.id, target.secret);
          const joined = await lobbyManager.join(target.id, target.secret);
          openManagedRoom(joined.room?.id || target.id);
          return null;
        }
        const info = await lobbyManager.inspect(target.id);
        if (!info.role) await lobbyManager.join(target.id);
        openManagedRoom(target.id);
        return null;
      } catch (failure) {
        return failure instanceof Error ? failure.message : '无法加入这个房间。';
      }
    },
    [openRoom, openManagedRoom],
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
      setOverlay('none');
    },
    [persist],
  );

  /** 外观类即时持久化：同步 App state + 落盘，不离页、不重连 */
  const persistDisplay = useCallback((next: Settings) => {
    settingsRef.current = next;
    setSettings(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await loadSettings();
      if (cancelled) return;
      setPalette(loaded.palette);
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
      if (next === 'active') {
        flushPendingReconnect();
        dmManager.resume();
        friendsManager.resume();
      }
    });
    return () => subscription.remove();
  }, []);

  // DM / 好友生命周期：只在 direct 模式挂载；依赖收紧到连法/上游，
  // 否则每次 openRoom 改 settings 都会把事件 WS / 列表拆了重建。
  const directMode = settings?.mode ?? 'direct';
  const upstream = settings?.upstreamOrigin ?? '';
  useEffect(() => {
    if (!settings || directMode !== 'direct' || !upstream) {
      dmManager.stop();
      friendsManager.stop();
      return;
    }
    dmManager.start(settings);
    friendsManager.start(settings);
    const off = sekaiPass.subscribe(() => {
      void dmManager.syncAuth();
      void friendsManager.syncAuth();
    });
    return () => {
      off();
      dmManager.stop();
      friendsManager.stop();
    };
    // settings 引用会随房间切换抖动；真正影响这两个 manager 的只有 mode + upstreamOrigin
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directMode, upstream]);

  // 房间大厅：直连模式下加载；登录态变化时补一次「我的房间」
  useEffect(() => {
    if (!settings || directMode !== 'direct' || !upstream) {
      lobbyManager.reset();
      return;
    }
    lobbyManager.configure(settings);
    void lobbyManager.load();
    const off = sekaiPass.subscribe(() => lobbyManager.refreshMine());
    return () => {
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directMode, upstream]);

  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as { room?: string } | null;
      if (data && typeof data.room === 'string') void openRoom(normalizeRoom(data.room));
    });
    return () => subscription.remove();
  }, [openRoom]);

  // 硬件返回键：覆盖层 → 主界面；主界面非左栏 → 回左栏；否则交给系统退出
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (overlay !== 'none') {
        if (overlay === 'managedRoom') setManagedRoomId('');
        setOverlay('none');
        setDmThread(null);
        return true;
      }
      if (pane !== 'rooms') {
        setPane('rooms');
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [overlay, pane]);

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
      // 深链里的房间可能是旧频道、64hex 私密房，也可能是 r_ 用户房：统一交给 enterTarget 分流
      else if (link.room) void enterTarget(link.room);
    };

    if (!initialLinkHandled.current) {
      initialLinkHandled.current = true;
      void (async () => handle(await Linking.getInitialURL()))();
    }
    const subscription = Linking.addEventListener('url', (event) => handle(event.url));
    return () => subscription.remove();
  }, [settings, applySetup, enterTarget]);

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
  const myId =
    settings.mode === 'direct' && sekaiPass.current().authenticated
      ? `sekai:${sekaiPass.current().sub}`
      : '';

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
        <StatusBar style="light" />
        {!configured || overlay === 'settings' ? (
          <SettingsScreen
            settings={settings}
            onDone={(next) => {
              setPalette(next.palette);
              setSettings(next);
              setOverlay('none');
            }}
            onPersist={persistDisplay}
          />
        ) : overlay === 'chat' ? (
          <ChatScreen
            settings={settings}
            onBack={() => setOverlay('none')}
            onOpenDm={async (peerId, peerName, sourceRoom) => {
              // 创建/打开会话后切到私信线程；失败时回到私信栏并让列表显示错误
              try {
                const conversation = await dmManager.create(peerId, sourceRoom);
                setPane('dm');
                setDmThread({ id: conversation.id, peerName });
                setOverlay('dmThread');
              } catch {
                setPane('dm');
                setDmThread(null);
                setOverlay('none');
              }
            }}
          />
        ) : overlay === 'managedRoom' && managedRoomId ? (
          <ManagedRoomScreen
            settings={settings}
            roomId={managedRoomId}
            onBack={() => {
              setManagedRoomId('');
              setOverlay('none');
            }}
          />
        ) : overlay === 'dmThread' && dmThread ? (
          <DmThreadScreen
            settings={settings}
            conversationId={dmThread.id}
            peerName={dmThread.peerName}
            myId={myId}
            onBack={() => {
              setPane('dm');
              setDmThread(null);
              setOverlay('none');
            }}
          />
        ) : (
          <MainScreen
            settings={settings}
            pane={pane}
            onPaneChange={setPane}
            onOpenRoom={(room) => void openRoom(room)}
            onOpenManaged={openManagedRoom}
            onEnterTarget={enterTarget}
            onOpenDm={(id, peerName) => {
              setPane('dm');
              setDmThread({ id, peerName });
              setOverlay('dmThread');
            }}
            onOpenFriendDm={async (peerId, displayName) => {
              // 好友之间没有共同房间，必须走 sourceType=friend 的建会话分支
              try {
                const conversation = await dmManager.create(peerId, '', 'friend');
                setPane('dm');
                setDmThread({ id: conversation.id, peerName: displayName });
                setOverlay('dmThread');
              } catch {
                setPane('dm');
                setDmThread(null);
                setOverlay('none');
              }
            }}
            onOpenSettings={() => setOverlay('settings')}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function createStyles() {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: rgb(color.canvas) },
    loading: {
      flex: 1,
      backgroundColor: rgb(color.canvas),
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
}
