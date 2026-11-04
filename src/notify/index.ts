/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { toPlainText } from '../sekai/tokenize';

let appActive = false;
let foregroundRoom: string | null = null;

/**
 * 前台不弹系统横幅：用户正看着 App 时由界面自己呈现。
 * 后台/锁屏时这里不会生效，交给系统按 hi 通道展示。
 */
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export function setAppActive(active: boolean): void {
  appActive = active;
}

export function setForegroundRoom(room: string | null): void {
  foregroundRoom = room;
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: '消息',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 200, 120, 200],
      lightColor: '#7c6fac',
    });
  }
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  const asked = await Notifications.requestPermissionsAsync();
  return asked.granted;
}

export type NotifyInput = {
  room: string;
  seq: number;
  sender: string;
  body: string;
};

/**
 * 本地通知。v1 的通知链路止于 JS 存活期间；
 * 常驻前台服务（M4）落地后，通知改由原生层直接发。
 */
export async function notifyMessage({ room, seq, sender, body }: NotifyInput): Promise<void> {
  if (appActive && foregroundRoom === room) return;
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: sender || 'Nightcord',
        body: toPlainText(body),
        data: { room, seq },
      },
      trigger: null,
    });
  } catch {
    // 没授通知权限时静默失败，不影响收消息
  }
}
