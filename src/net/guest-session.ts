/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 访客会话。上游的规矩（backend/src/guest.ts）：
 *
 *   POST /api/guest/session  → { id: 'guest:<uuid>', expiresAt } + Set-Cookie __Host-nightcord_guest=…
 *   WS 握手必须带上这条 Cookie，否则握手成功但**永远收不到任何帧**（服务端拿不到身份就不给你开会话）
 *
 * 浏览器里 Cookie 由浏览器自己存，所以上游网页端只写 `credentials: 'include'`。
 * RN 的 fetch 和 WebSocket 是两套网络栈，Cookie 不会自动带过去，只能自己抓出来塞进握手头。
 * 服务端 verifyGuest 要求**恰好一条**该 Cookie，所以头里只能有它。
 */

import * as nativeRelay from '../../modules/relay-service';
import { WEB_ORIGIN } from '../config';

export type GuestSession = {
  /** 形如 `__Host-nightcord_guest=v1.…`，直接放进握手头 */
  cookie: string;
  /** `guest:<uuid>`，用来判定「哪条消息是我发的」 */
  id: string;
  expiresAt: number;
};

const COOKIE_NAME = '__Host-nightcord_guest';
/** 服务端在剩余寿命不足 30 天时会换发 cookie，我们按同一个余量判断要不要重取。 */
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;
const VALID_ID = /^guest:[0-9a-f-]{36}$/;

const cache = new Map<string, GuestSession>();
const inflight = new Map<string, Promise<GuestSession>>();

function httpOriginOf(origin: string): string {
  return origin.replace(/^ws/, 'http').replace(/\/+$/, '');
}

/** 从 `set-cookie` 里挑出那一条。RN 可能把多条 set-cookie 用逗号拼在一起。 */
function pickCookie(header: string | null): string {
  if (!header) return '';
  for (const part of header.split(/,(?=[^;]+=)/)) {
    const pair = part.split(';')[0].trim();
    if (pair.startsWith(`${COOKIE_NAME}=`)) return pair;
  }
  return '';
}

export function cachedGuestSession(origin: string): GuestSession | null {
  const hit = cache.get(httpOriginOf(origin));
  return hit && hit.expiresAt > Date.now() ? hit : null;
}

/**
 * 取（必要时新建）访客会话。
 *
 * @param origin 上游 ws 地址；`wss://host` 会被换成 `https://host`
 * @param force  忽略缓存重取一次（上游报 guest_session_required 时用）
 */
export async function ensureGuestSession(origin: string, force = false): Promise<GuestSession> {
  // 原生前台服务已经在用一条访客身份：同一个 App 不能变成两个访客，
  // 所以原生手上有凭据时优先用它，别自己再建一条。
  if (!force) {
    const nativeCookie = nativeRelay.guestCookie();
    if (nativeCookie) {
      return { cookie: nativeCookie, id: '', expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
    }
  }

  const base = httpOriginOf(origin);
  const cached = cache.get(base);
  if (!force && cached && cached.expiresAt - Date.now() > RENEW_BEFORE_MS) return cached;
  const pending = inflight.get(base);
  if (pending) return pending;

  const task = createGuestSession(base, force ? null : cached ?? null).finally(() => inflight.delete(base));
  inflight.set(base, task);
  return task;
}

async function createGuestSession(base: string, previous: GuestSession | null): Promise<GuestSession> {
  const headers: Record<string, string> = { origin: WEB_ORIGIN };
  // 带上旧 Cookie，服务端会沿用同一个 guest uuid 而不是发一个新的身份
  if (previous?.cookie) headers.cookie = previous.cookie;

  let response: Response;
  try {
    response = await fetch(`${base}/api/guest/session`, { method: 'POST', headers });
  } catch (error) {
    throw new Error(`拿不到访客会话：${String(error)}`);
  }

  let payload: { id?: string; expiresAt?: number; error?: string; code?: string; retryAfter?: number } = {};
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    /* 非 JSON 由下面的判断兜住 */
  }

  if (!response.ok) {
    const error = new Error(payload.error || `访客会话失败：HTTP ${response.status}${payload.code ? ` (${payload.code})` : ''}`) as Error & {
      retryAfter?: number;
    };
    // 429 带冷却秒数（body.retryAfter 或 Retry-After 头）：调用方要拿它推迟重连
    const retryAfter =
      typeof payload.retryAfter === 'number' && payload.retryAfter > 0
        ? payload.retryAfter
        : Number(response.headers.get('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfter = retryAfter;
    throw error;
  }
  if (typeof payload.id !== 'string' || !VALID_ID.test(payload.id)) {
    throw new Error('上游返回的访客身份形状不对');
  }

  const cookie = pickCookie(response.headers.get('set-cookie')) || previous?.cookie || '';
  if (!cookie) {
    // 这是「浏览器不允许保存 Cookie」在原生端的等价形态：拿不到凭据就收不到消息
    throw new Error('访客凭据没有下发');
  }

  const session: GuestSession = {
    cookie,
    id: payload.id,
    expiresAt: Number(payload.expiresAt) || Date.now() + 180 * 24 * 60 * 60 * 1000,
  };
  cache.set(base, session);
  return session;
}

/** 换账号/退出直连时清掉，下次连会拿一个新身份。 */
export function forgetGuestSession(origin?: string): void {
  if (origin) cache.delete(httpOriginOf(origin));
  else cache.clear();
}
