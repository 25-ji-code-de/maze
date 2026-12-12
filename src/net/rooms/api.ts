/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 房间 REST 客户端（大厅 / 加入 / 邀请）。
 * 只有 config 与公开列表允许匿名，其余都要 SEKAI Pass Bearer。
 *
 * 端点来源：nightcord/backend/src/rooms/routes.ts。
 */

import { WEB_ORIGIN, type Settings } from '../../config';
import * as sekaiPass from '../sekai-pass';
import {
  RoomError,
  publicCursor,
  type LobbyRoom,
  type MyRoom,
  type RoomConfig,
  type RoomRole,
  type RoomSummary,
} from './types';

const REQUEST_TIMEOUT_MS = 15_000;

type RoomsApiDeps = {
  fetcher?: typeof fetch;
  getAccessToken?: () => Promise<string | null>;
};

export function httpOrigin(upstreamOrigin: string): string {
  return upstreamOrigin.replace(/^ws/, 'http').replace(/\/$/, '');
}

export class RoomsApi {
  private origin = '';
  private deps: RoomsApiDeps;

  constructor(deps: RoomsApiDeps = {}) {
    this.deps = deps;
  }

  setOrigin(upstreamOrigin: string): void {
    this.origin = httpOrigin(upstreamOrigin);
  }

  // --- 大厅 ---------------------------------------------------------------

  /** 大厅开关与官方频道；匿名可读。 */
  config(): Promise<RoomConfig> {
    return this.call<RoomConfig>('/api/rooms/config', { anonymous: true });
  }

  /** 公开房间列表（listed + 未被审核隐藏），20/页。 */
  async publicRooms(cursor?: string): Promise<{ rooms: LobbyRoom[]; next: string | null }> {
    const path = `/api/rooms${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page = await this.call<{ rooms?: LobbyRoom[]; cursor?: string | null }>(path, {
      anonymous: true,
    });
    return {
      rooms: (page.rooms ?? []).filter((room) => room?.id),
      next: publicCursor(page),
    };
  }

  /** 我加入过的用户房（只有 id + 加入时的名字）。 */
  async myRooms(cursor?: string): Promise<{ rooms: MyRoom[]; next: string | null }> {
    const path = `/api/me/rooms${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page = await this.call<{ rooms?: MyRoom[]; cursor?: string | null }>(path);
    return { rooms: page.rooms ?? [], next: page.cursor ?? null };
  }

  // --- 房间 ---------------------------------------------------------------

  get(id: string): Promise<{ room: RoomSummary; role: RoomRole }> {
    return this.call<{ room: RoomSummary; role: RoomRole }>(`/api/rooms/${id}`);
  }

  join(id: string): Promise<{ room: RoomSummary; role: RoomRole }> {
    return this.call<{ room: RoomSummary; role: RoomRole }>(`/api/rooms/${id}/join`, {
      method: 'POST',
    });
  }

  leave(id: string): Promise<{ role: RoomRole }> {
    return this.call<{ role: RoomRole }>(`/api/rooms/${id}/leave`, { method: 'POST' });
  }

  invitePreview(id: string, secret: string): Promise<{ room: RoomSummary; role: RoomRole }> {
    return this.call<{ room: RoomSummary; role: RoomRole }>(`/api/rooms/${id}/invites/preview`, {
      method: 'POST',
      body: { secret },
    });
  }

  inviteAccept(id: string, secret: string): Promise<{ room: RoomSummary; role: RoomRole }> {
    return this.call<{ room: RoomSummary; role: RoomRole }>(`/api/rooms/${id}/invites/accept`, {
      method: 'POST',
      body: { secret },
    });
  }

  // --- HTTP ---------------------------------------------------------------

  private async call<T>(
    path: string,
    options: {
      anonymous?: boolean;
      method?: 'GET' | 'POST';
      body?: Record<string, unknown>;
    } = {},
  ): Promise<T> {
    const { anonymous = false, body = {} } = options;
    // 不能靠「body 是否为空」推断方法：join/leave 的 body 就是 {}，会被误判成 GET
    const method = options.method ?? (Object.keys(body).length ? 'POST' : 'GET');
    const hasBody = method === 'POST';
    const token = anonymous ? null : await this.token();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const fetcher = this.deps.fetcher ?? fetch;
      const response = await fetcher(this.origin + path, {
        method,
        signal: controller.signal,
        headers: {
          Origin: WEB_ORIGIN,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(hasBody ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      if (__DEV__ && !response.ok) console.log('[rooms] fail', response.status, path, text.slice(0, 200));
      let value: T & { code?: string; retryAfter?: number };
      try {
        value = JSON.parse(text);
      } catch {
        throw new RoomError('rooms_unavailable', response.status);
      }
      if (!response.ok) {
        throw new RoomError(value.code || 'rooms_unavailable', response.status, value.retryAfter);
      }
      return value;
    } finally {
      clearTimeout(timer);
    }
  }

  private async token(): Promise<string> {
    const get = this.deps.getAccessToken ?? sekaiPass.accessToken;
    const token = await get();
    if (!token) throw new RoomError('login_required');
    return token;
  }
}

export const roomsApi = new RoomsApi();

/** 供 lobby 与 session 共用的默认 origin。 */
export function configureRooms(settings: Settings): void {
  roomsApi.setOrigin(settings.upstreamOrigin);
}
