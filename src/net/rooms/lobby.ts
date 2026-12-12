/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 房间大厅的状态：官方频道、公开房间（分页）、我的房间，以及加入流程。
 * 只是一个很薄的门面——协议细节都在 api.ts。
 */

import type { Settings } from '../../config';
import * as sekaiPass from '../sekai-pass';
import { configureRooms, roomsApi } from './api';
import { RoomError, type LobbyRoom, type MyRoom, type OfficialChannel, type RoomRole, type RoomSummary } from './types';

const MY_ROOM_LIMIT = 5;

export type LobbyState = {
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  /** 状态行（空 = 正常） */
  status: string;
  mode: string;
  create: boolean;
  discovery: boolean;
  official: OfficialChannel[];
  publicRooms: LobbyRoom[];
  publicCursor: string | null;
  myRooms: MyRoom[];
  /** 正在加入的房间 id */
  joining: string;
};

const initialState: LobbyState = {
  loaded: false,
  loading: false,
  loadingMore: false,
  status: '',
  mode: '',
  create: false,
  discovery: false,
  official: [],
  publicRooms: [],
  publicCursor: null,
  myRooms: [],
  joining: '',
};

type Listener = () => void;

class LobbyStore {
  private state: LobbyState = initialState;
  private listeners = new Set<Listener>();

  getState = (): LobbyState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<LobbyState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  reset(): void {
    this.set({ ...initialState });
  }
}

export const lobbyStore = new LobbyStore();

export class LobbyManager {
  private generation = 0;
  private loading = false;
  private loadingMore = false;

  configure(settings: Settings): void {
    configureRooms(settings);
  }

  /** 首次/手动刷新：config + 公开首页 + 我的房间。 */
  async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const gen = this.generation;
    lobbyStore.set({ loading: true, status: '' });
    try {
      const config = await roomsApi.config();
      if (gen !== this.generation) return;
      lobbyStore.set({
        mode: config.mode,
        create: !!config.create,
        discovery: !!config.discovery,
        official: (config.official ?? []).filter((room) => room?.id),
      });
      if (config.discovery) {
        const page = await roomsApi.publicRooms();
        if (gen !== this.generation) return;
        lobbyStore.set({ publicRooms: page.rooms, publicCursor: page.next });
      } else {
        lobbyStore.set({ publicRooms: [], publicCursor: null });
      }
      if (this.currentUserId()) {
        const mine = await this.loadMyRooms();
        if (gen !== this.generation) return;
        lobbyStore.set({ myRooms: mine });
      } else {
        lobbyStore.set({ myRooms: [] });
      }
      if (gen !== this.generation) return;
      lobbyStore.set({ loaded: true, status: '' });
    } catch (failure) {
      if (gen !== this.generation) return;
      lobbyStore.set({ status: messageOf(failure) });
    } finally {
      if (gen === this.generation) {
        this.loading = false;
        lobbyStore.set({ loading: false });
      }
    }
  }

  async loadMore(): Promise<void> {
    const { publicCursor, loadingMore } = lobbyStore.getState();
    if (!publicCursor || loadingMore || this.loadingMore) return;
    this.loadingMore = true;
    const gen = this.generation;
    lobbyStore.set({ loadingMore: true });
    try {
      const page = await roomsApi.publicRooms(publicCursor);
      if (gen !== this.generation) return;
      const seen = new Set(lobbyStore.getState().publicRooms.map((room) => room.id));
      lobbyStore.set({
        publicRooms: [
          ...lobbyStore.getState().publicRooms,
          ...page.rooms.filter((room) => !seen.has(room.id)),
        ],
        publicCursor: page.next,
      });
    } catch (failure) {
      if (gen !== this.generation) return;
      lobbyStore.set({ status: messageOf(failure) });
    } finally {
      if (gen === this.generation) {
        this.loadingMore = false;
        lobbyStore.set({ loadingMore: false });
      }
    }
  }

  /** 登录/登出后同步「我的房间」。 */
  refreshMine(): void {
    const gen = this.generation;
    void (async () => {
      if (!this.currentUserId()) {
        lobbyStore.set({ myRooms: [] });
        return;
      }
      const mine = await this.loadMyRooms();
      if (gen === this.generation) lobbyStore.set({ myRooms: mine });
    })();
  }

  /** 未加入时先拿房间信息用于「确认加入」。 */
  async inspect(id: string): Promise<{ room: RoomSummary; role: RoomRole }> {
    return roomsApi.get(id);
  }

  /** 邀请链接预览（带 #invite= 时）。 */
  async preview(id: string, secret: string): Promise<{ room: RoomSummary; role: RoomRole }> {
    return roomsApi.invitePreview(id, secret);
  }

  /**
   * 加入房间（幂等）：已是成员就直接返回；带 secret 走邀请接受。
   * 加入成功后立刻刷新「我的房间」，大厅里同步显示。
   */
  async join(
    id: string,
    secret?: string,
  ): Promise<{ room: RoomSummary; role: RoomRole }> {
    lobbyStore.set({ joining: id, status: '' });
    try {
      const value = secret
        ? await roomsApi.inviteAccept(id, secret)
        : await roomsApi.join(id);
      this.refreshMine();
      return value;
    } finally {
      lobbyStore.set({ joining: '' });
    }
  }

  reset(): void {
    this.generation += 1;
    this.loading = false;
    this.loadingMore = false;
    lobbyStore.reset();
  }

  private currentUserId(): string | null {
    const auth = sekaiPass.current();
    return auth.authenticated && auth.sub ? `sekai:${auth.sub}` : null;
  }

  private async loadMyRooms(): Promise<MyRoom[]> {
    const rooms: MyRoom[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MY_ROOM_LIMIT; page += 1) {
      const value: { rooms: MyRoom[]; next: string | null } = await roomsApi.myRooms(cursor ?? undefined);
      rooms.push(...value.rooms.filter((room) => room?.id));
      cursor = value.next;
      if (!cursor) break;
    }
    return rooms;
  }
}

function messageOf(failure: unknown): string {
  if (failure instanceof RoomError) return failure.message;
  if (failure instanceof Error && failure.name === 'AbortError') return '请求超时，请检查网络。';
  return '操作未完成，请检查网络后重试。';
}

export const lobbyManager = new LobbyManager();
