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
};

let native: NativeRelayModule | null = null;
try {
  native = requireNativeModule<NativeRelayModule>('RelayService');
} catch {
  native = null;
}

export const isAvailable = native !== null;

type RelayEvents = {
  onFrame: (event: { raw: string }) => void;
  onState: (event: { state: string }) => void;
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

export function updateViewing(active: boolean, room: string | null): void {
  native?.updateViewing(active, room);
}

export function onFrame(listener: (raw: string) => void): () => void {
  const subscription = emitter?.addListener('onFrame', (event: { raw: string }) => {
    listener(event.raw);
  });
  return () => subscription?.remove();
}

export function onState(listener: (state: 'up' | 'down') => void): () => void {
  const subscription = emitter?.addListener('onState', (event: { state: string }) => {
    listener(event.state === 'up' ? 'up' : 'down');
  });
  return () => subscription?.remove();
}
