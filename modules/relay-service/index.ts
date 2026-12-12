/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 原生前台服务（modules/relay-service）的 JS 外壳。
 *
 * Expo Go 里没有这个原生模块，`isAvailable` 为 false，客户端会自动退回
 * 纯 JS 的 WebSocket（前台可用、后台会因进程挂起而收不到）。
 */

import { EventEmitter, requireNativeModule } from 'expo-modules-core';

type NativeRelayModule = {
  isAvailable(): boolean;
  isRunning(): boolean;
  start(url: string, auth: string, sinceJson: string, identity: string): boolean;
  stop(): void;
  send(frame: string): boolean;
  updateViewing(active: boolean, room: string | null): void;
  isUpstreamRunning(): boolean;
  startUpstream(origin: string, roomsJson: string, name: string): boolean;
  stopUpstream(): void;
  sendUpstream(room: string, text: string): boolean;
  sendUpstreamControl(room: string, frameJson: string): boolean;
  guestCookie(): string;
  roomMembers(room: string): string;
  authState(): AuthState;
  accessToken(force: boolean): Promise<string | null>;
  beginLogin(): string;
  cancelLogin(): void;
  logout(): void;
  deliverLoginCallback(query: Record<string, string>): boolean;
};

/** SEKAI Pass 登录态。凭据本身留在原生层，这里只有展示用的信息。 */
export type AuthState = {
  authenticated: boolean;
  displayName: string;
  sub: string;
  avatarUrl: string | null;
  expiresAt: number;
};

let native: NativeRelayModule | null = null;
try {
  native = requireNativeModule<NativeRelayModule>('RelayService');
} catch {
  native = null;
}

export const isAvailable = native !== null;

type RelayEvents = {
  onFrame: (event: { raw: string; room: string }) => void;
  onState: (event: { state: string }) => void;
  onAuth: (event: { ok: boolean; message: string; state?: AuthState }) => void;
};

const emitter = native ? new EventEmitter<RelayEvents>(native as never) : null;

export function isRunning(): boolean {
  return native ? native.isRunning() : false;
}

export function start(url: string, auth: string, since: Record<string, number>, identity = ''): boolean {
  if (!native) return false;
  return native.start(url, auth, JSON.stringify(since), identity);
}

export function stop(): void {
  native?.stop();
}

/** @returns 是否已交给原生 socket（原生没连上时为 false，调用方自行兜底） */
export function send(frame: unknown): boolean {
  if (!native) return false;
  return native.send(JSON.stringify(frame));
}

/**
 * 直连官方后端：连接、心跳、重连、通知全在原生层，一个房间一条连接。
 * @returns 是否已交给原生服务
 */
export function startUpstream(origin: string, rooms: string[], name: string): boolean {
  if (!native) return false;
  return native.startUpstream(origin, JSON.stringify(rooms), name);
}

export function stopUpstream(): void {
  native?.stopUpstream();
}

export function isUpstreamRunning(): boolean {
  return native ? native.isUpstreamRunning() : false;
}

/** @returns 是否已交给原生 socket（未 ready 时原生会自己排队） */
export function sendUpstream(room: string, text: string): boolean {
  if (!native) return false;
  return native.sendUpstream(room, text);
}

/**
 * 控制帧原样上 socket（voice:ticket 等语音信令，不包 message 壳）。
 * @returns false = 连接未 ready，调用方应视作 chat_unavailable 稍后重试
 */
export function sendUpstreamControl(room: string, frameJson: string): boolean {
  if (!native) return false;
  return native.sendUpstreamControl(room, frameJson);
}

// --- SEKAI Pass ---------------------------------------------------------

const EMPTY_AUTH: AuthState = {
  authenticated: false,
  displayName: '',
  sub: '',
  avatarUrl: null,
  expiresAt: 0,
};

export function authState(): AuthState {
  return native ? native.authState() : EMPTY_AUTH;
}

/**
 * 有效 access token（DM REST/WS 用）。快过期会先走原生刷新；
 * 未登录 / 刷新失败返回 null。token 不落 JS 存储。
 */
export async function accessToken(force = false): Promise<string | null> {
  if (!native) return null;
  try {
    return await native.accessToken(force);
  } catch {
    return null;
  }
}

/**
 * 开始登录：原生挂上深链回调（uk.nightcord.mobile://oauth/callback）并返回授权地址，
 * 拿系统浏览器打开即可。浏览器授权后 IdP 302 回包名深链，MainActivity 拦截交给原生层。
 * 结果从 onAuth 事件回来。
 * @returns 授权地址；空串表示拿不到（比如没有 react context）
 */
export function beginLogin(): string {
  return native ? native.beginLogin() : '';
}

export function cancelLogin(): void {
  native?.cancelLogin();
}

/**
 * 把包名深链的 query 转交给等待中的登录流程。
 * App 的 Linking 收到 uk.nightcord.mobile://oauth/callback?code=... 后调用。
 * @returns 是否被消费（false=没人等回调）
 */
export function deliverLoginCallback(query: Record<string, string>): boolean {
  return native ? native.deliverLoginCallback(query) : false;
}

export function logout(): void {
  native?.logout();
}

export function onAuth(
  listener: (event: { ok: boolean; message: string; state?: AuthState }) => void,
): () => void {
  const subscription = emitter?.addListener('onAuth', listener);
  return () => subscription?.remove();
}

/** 某个房间的在线名单（JSON 数组字符串；空数组表示还没拿到）。 */
export function roomMembers(room: string): string {
  return native ? native.roomMembers(room) : '[]';
}

/** 原生服务持有的访客凭据；空串表示原生还没拿到。 */
export function guestCookie(): string {
  return native ? native.guestCookie() : '';
}

export function updateViewing(active: boolean, room: string | null): void {
  native?.updateViewing(active, room);
}

/** @param listener room 只在直连模式有值（一房间一条连接）；中继模式为空串 */
export function onFrame(listener: (raw: string, room: string) => void): () => void {
  const subscription = emitter?.addListener('onFrame', (event: { raw: string; room: string }) => {
    listener(event.raw, event.room ?? '');
  });
  return () => subscription?.remove();
}

export function onState(listener: (state: 'up' | 'down') => void): () => void {
  const subscription = emitter?.addListener('onState', (event: { state: string }) => {
    listener(event.state === 'up' ? 'up' : 'down');
  });
  return () => subscription?.remove();
}
