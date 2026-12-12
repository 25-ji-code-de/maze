/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import * as nativeRelay from '../../modules/relay-service';
import { toPlainText } from '../sekai/tokenize';

let appActive = false;
/** 会话页正在显示的房间；null 表示用户停在房间列表或别处。 */
let viewingRoom: string | null = null;
/**
 * 正在看的房间是否停在列表底部（inverted 下 offset≈0 = 最新）。
 * 新语义（T16.2 对齐上游）：只有在底部才算「正在读」——滚上去读历史时
 * 新消息要计入未读，不能落库就推进已读游标。
 */
let viewingAtBottom = true;

/**
 * 这里一律允许展示：是否该打扰用户已经由 notifyMessage 按
 * 「是否正在看这个房间」判过了，再吞一次会让「在别的界面收到消息」静默丢失。
 */
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export function setAppActive(active: boolean): void {
  appActive = active;
  // 原生服务在后台自己发通知，必须知道 App 是否在前台
  nativeRelay.updateViewing(active, viewingRoom);
}

export function setViewingRoom(room: string | null): void {
  viewingRoom = room;
  viewingAtBottom = true; // 换房/离开后默认视为到底，直到 ChatScreen 恢复书签再改
  nativeRelay.updateViewing(appActive, room);
}

export function getViewingRoom(): string | null {
  return viewingRoom;
}

export function setViewingAtBottom(atBottom: boolean): void {
  viewingAtBottom = atBottom;
}

export function isViewingAtBottom(): boolean {
  return viewingAtBottom;
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    try {
      // Expo Go 的 channel manager 会抛 NPE（development build 正常），
      // 失败也不该挡住后面的授权流程。
      await Notifications.setNotificationChannelAsync('default', {
        name: '消息',
        importance: Notifications.AndroidImportance.HIGH,
      });
    } catch {
      /* 忽略：没有渠道就用系统默认 */
    }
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
 *
 * @param options.force 跳过「原生服务在发」「正在看这个房间」两道抑制。
 *        开发设置里的测试通知用它——否则 dev build 上原生服务一活着，
 *        这条按钮永远什么都不做。
 * @returns 是否真的调度了一条通知。
 */
export async function notifyMessage(
  { room, seq, sender, body }: NotifyInput,
  options: { force?: boolean } = {},
): Promise<boolean> {
  // 只有"App 在前台且正看着这个房间"才不打扰；停在房间列表时也要通知。
  //
  // 原生服务活着时通知由它发，这里必须跳过，否则一条消息会弹两次。两个服务都要看：
  //   - isRunning()          中继服务（relay 模式）
  //   - isUpstreamRunning()  直连服务（direct 模式）
  // 之前只看了前者，直连模式下这一行等于没写；更糟的是 JS 这边的「已就绪」标记
  // 在原生重连后不会重置，于是重放的历史也被当成新消息弹一遍。
  if (!options.force) {
    if (nativeRelay.isRunning() || nativeRelay.isUpstreamRunning()) return false;
    if (appActive && viewingRoom === room) return false;
  }
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: sender || 'Nightcord',
        body: toPlainText(body),
        data: { room, seq },
      },
      trigger: null,
    });
    return true;
  } catch {
    // 没授通知权限时静默失败，不影响收消息
    return false;
  }
}
