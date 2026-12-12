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
 * 回调形状：IdP 不认自定义 scheme，但接受包名写法，所以回调是
 * 包名深链 uk.nightcord.mobile://oauth/callback，MainActivity 拦截后交给原生层，
 * 不需要任何服务器参与登录。
 */

import { Linking } from 'react-native';
import * as nativeRelay from '../../modules/relay-service';
import type { AuthState } from '../../modules/relay-service';

export type { AuthState };

/** 登录最多等这么久；超时就把等待中的深链回调撤掉。 */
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
 * 走一遍授权：原生挂上深链回调 → 打开系统浏览器 → 浏览器被 IdP 302 回
 * uk.nightcord.mobile://oauth/callback → MainActivity 拦截 → 换 token。
 * @throws 浏览器没回来、state 不匹配等
 */
export async function login(): Promise<AuthState> {
  if (!nativeRelay.isAvailable) throw new Error('当前环境没有原生模块，无法登录');

  const authorizeUrl = nativeRelay.beginLogin();
  if (!authorizeUrl) throw new Error('拿不到授权地址');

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

/**
 * 有效 access token（DM 用）。凭据在原生层刷新，JS 按需取、用完即弃。
 * @param force 上游明确报登录失效时强制换一次
 * @returns null = 未登录或刷新失败
 */
export async function accessToken(force = false): Promise<string | null> {
  return nativeRelay.accessToken(force);
}
