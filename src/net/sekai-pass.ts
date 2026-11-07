/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAI Pass 登录。真正的实现在原生层（modules/relay-service 的 SekaiPass.kt）：
 *
 *   - 上游的 auth lease 只有 5 分钟，到点必须换 token；
 *   - refresh token 每次刷新都轮换，旧的立刻失效。
 * 所以凭据只能有一个持有者，而且必须在 JS 被挂起时也能刷新 —— 那就是原生层。
 * 这里只是"把系统浏览器打开、等结果回来"的一层薄壳。
 *
 * 回调形状：IdP 只接受 https 或 http://localhost，所以我们用手机本地回环
 * （http://localhost:53682/callback），不需要任何服务器参与登录。
 */

import { Linking } from 'react-native';
import * as nativeRelay from '../../modules/relay-service';
import type { AuthState } from '../../modules/relay-service';

export type { AuthState };

/** 登录最多等这么久；超时就把回环监听撤掉。 */
const LOGIN_TIMEOUT_MS = 5 * 60_000;

export const EMPTY_AUTH: AuthState = {
  authenticated: false,
  displayName: '',
  sub: '',
  avatarUrl: null,
  expiresAt: 0,
};

/** 原生模块可用才有登录；Expo Go 里没有。 */
export function isSupported(): boolean {
  return nativeRelay.isAvailable;
}

export function current(): AuthState {
  return nativeRelay.isAvailable ? nativeRelay.authState() : EMPTY_AUTH;
}

/**
 * 走一遍授权：原生起回环监听 → 打开系统浏览器 → 浏览器回到 localhost → 换 token。
 * @throws 浏览器没回来、state 不匹配、端口占用等
 */
export async function login(): Promise<AuthState> {
  if (!nativeRelay.isAvailable) throw new Error('当前环境没有原生模块，无法登录');

  const authorizeUrl = nativeRelay.beginLogin();
  if (!authorizeUrl) throw new Error('本地回环端口 53682 绑不上（可能被别的进程占用）');

  let settled = false;
  const result = new Promise<AuthState>((resolve, reject) => {
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      action();
    };
    const timer = setTimeout(() => {
      finish(() => {
        nativeRelay.cancelLogin();
        reject(new Error('登录超时，已取消'));
      });
    }, LOGIN_TIMEOUT_MS);

    const unsubscribe = nativeRelay.onAuth((event) => {
      finish(() => {
        if (event.ok && event.state) resolve(event.state);
        else reject(new Error(event.message || '登录失败'));
      });
    });
  });

  await Linking.openURL(authorizeUrl);
  return result;
}

/** 登出：撤销 refresh token 并清本地凭据。 */
export async function logout(): Promise<AuthState> {
  if (!nativeRelay.isAvailable) return EMPTY_AUTH;
  return new Promise<AuthState>((resolve) => {
    const unsubscribe = nativeRelay.onAuth(() => {
      unsubscribe();
      resolve(nativeRelay.authState());
    });
    nativeRelay.logout();
  });
}

/** 订阅登录态变化（登录/登出都可能从原生侧发起）。 */
export function subscribe(listener: (state: AuthState) => void): () => void {
  return nativeRelay.onAuth((event) => {
    listener(event.state ?? current());
  });
}
