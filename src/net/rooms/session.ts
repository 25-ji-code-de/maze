/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * ManagedRoom（用户房）的会话：一条 WS、auth 帧起手、5 分钟租约。
 * 与旧房间客户端（upstream-ws.ts）是两套协议，不要混用：
 *   - 这里只服务 r_<32hex> 的房间（/api/rooms/<id>/websocket）
 *   - 官方频道与 64 位私密房仍然走 upstreamClient
 *
 * 对齐上游 js/services/rooms.js + js/network/managed-room-session.js。
 */

import { WEB_ORIGIN, type Settings } from '../../config';
import * as sekaiPass from '../sekai-pass';
import { httpOrigin } from './api';
import { RoomError, type RoomMessage, type RoomRole, type RoomSummary, type RoomVisibility } from './types';

/** RN 的 WebSocket 支持第三参数传 headers（握手用），DOM 类型里没有。 */
const RNWebSocket = WebSocket as unknown as new (
  url: string,
  protocols?: string | string[] | null,
  options?: { headers?: Record<string, string> },
) => WebSocket;

const CONNECT_TIMEOUT_MS = 12_000;
const RENEW_MARGIN_MS = 60_000;
const MAX_RETRY_MS = 30_000;

export type ManagedViewState = {
  roomId: string;
  room: RoomSummary | null;
  role: RoomRole;
  userId: string;
  ready: boolean;
  /** 连接状态/错误文案（空 = 正常） */
  status: string;
  messages: RoomMessage[];
  /** 本地乐观回显：已发出但还没收到服务端回声的消息（按 clientMessageId 去重） */
  echoes: RoomMessage[];
  /** 发送中的 clientMessageId */
  pending: string[];
  online: number;
  members: number;
  moreBefore: boolean;
  loadingOlder: boolean;
  visibility: RoomVisibility | null;
  /** 需要先确认房间显示规则，确认前不能收发 */
  visibilityRequired: boolean;
};

const initialState: ManagedViewState = {
  roomId: '',
  room: null,
  role: null,
  userId: '',
  ready: false,
  status: '',
  messages: [],
  echoes: [],
  pending: [],
  online: 0,
  members: 0,
  moreBefore: false,
  loadingOlder: false,
  visibility: null,
  visibilityRequired: false,
};

type Listener = () => void;

class ManagedStore {
  private state: ManagedViewState = initialState;
  private listeners = new Set<Listener>();

  getState = (): ManagedViewState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<ManagedViewState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  reset(): void {
    this.set({ ...initialState });
  }
}

export const managedStore = new ManagedStore();

type PendingRequest = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};

function randomId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class ManagedRoomSession {
  private socket: WebSocket | null = null;
  private generation = 0;
  private roomId = '';
  private origin = '';
  private stopped = true;
  private ready = false;
  private expiresAt = 0;
  private attempt = 0;

  private messages = new Map<number, RoomMessage>();
  /** 发送后立刻显示；收到服务端回声（message/ack）时按 clientMessageId 移除 */
  private echoes = new Map<string, RoomMessage>();
  private syncedSeq = 0;
  private latestSeq = 0;
  private pending = new Set<string>();
  private requests = new Map<string, PendingRequest>();
  private moreBefore = false;
  private loaded = false;
  private online: string[] = [];
  private memberCount = 0;

  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private renewTimer: ReturnType<typeof setTimeout> | null = null;
  private leaseTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private syncing: Promise<void> | null = null;

  configure(settings: Settings): void {
    this.origin = httpOrigin(settings.upstreamOrigin);
  }

  // --- 生命周期 -----------------------------------------------------------

  enter(roomId: string, settings?: Settings): void {
    // 自己带 settings：Fast Refresh 会重建单例，靠外部 configure 容易漏
    if (settings) this.configure(settings);
    if (!this.origin) {
      managedStore.set({ status: '房间服务地址没有配置，请回到设置里重新保存。' });
      return;
    }
    const gen = (this.generation += 1);
    this.roomId = roomId;
    this.stopped = false;
    this.attempt = 0;
    this.resetState();
    managedStore.set({ roomId });
    void this.connect(gen);
  }

  exit(): void {
    this.generation += 1;
    this.stopped = true;
    this.teardown();
    this.resetState();
    managedStore.reset();
  }

  /** 手动重试（错误状态下的「重新连接」）。 */
  retry(): void {
    if (this.stopped || !this.roomId) return;
    const gen = (this.generation += 1);
    this.attempt = 0;
    this.teardown();
    managedStore.set({ status: '' });
    void this.connect(gen);
  }

  // --- 动作 ---------------------------------------------------------------

  async send(text: string): Promise<void> {
    const body = text.trim();
    if (!body || !this.roomId) return;
    if (!this.socket || this.socket.readyState !== 1 || !this.canSend()) {
      throw new RoomError('rooms_unavailable');
    }
    const clientMessageId = randomId();
    this.pending.add(clientMessageId);
    this.echoes.set(clientMessageId, {
      seq: 0,
      senderId: managedStore.getState().userId,
      clientMessageId,
      timestamp: Date.now(),
      kind: 'text',
      text: body,
    });
    this.push();
    this.socket.send(
      JSON.stringify({
        type: 'send',
        kind: 'text',
        text: body,
        clientMessageId,
        requestId: clientMessageId,
      }),
    );
  }

  async older(): Promise<void> {
    if (!this.messages.size || managedStore.getState().loadingOlder) return;
    const before = Math.min(...this.messages.keys());
    managedStore.set({ loadingOlder: true });
    try {
      const value = (await this.request('history', { beforeSeq: before })) as {
        messages?: RoomMessage[];
        more?: boolean;
      };
      this.merge(value.messages ?? []);
      this.moreBefore = !!value.more;
      this.push();
    } catch {
      /* 状态行已提示 */
    } finally {
      managedStore.set({ loadingOlder: false });
    }
  }

  /** 显示规则确认/切换（online / offline / hidden）。 */
  setVisibility(visibility: RoomVisibility): void {
    if (!this.socket || this.socket.readyState !== 1) return;
    const policy = managedStore.getState().room?.visibilityPolicy;
    this.socket.send(
      JSON.stringify({
        type: 'room:visibility',
        visibility,
        // 首次确认必须回传策略值，否则服务端 409
        ...(managedStore.getState().visibilityRequired && policy ? { confirmPolicy: policy } : {}),
        requestId: randomId(),
      }),
    );
  }

  // --- 连接 ---------------------------------------------------------------

  private async connect(gen: number): Promise<void> {
    if (this.stopped || gen !== this.generation) return;
    let token: string | null = null;
    try {
      token = await sekaiPass.accessToken();
    } catch {
      token = null;
    }
    if (gen !== this.generation) return;
    if (!token) {
      managedStore.set({ status: '请先用 SEKAI Pass 登录。' });
      return;
    }
    managedStore.set({ status: this.attempt ? '重连中…' : '连接中…' });

    const url = `${this.origin.replace(/^http/, 'ws')}/api/rooms/${this.roomId}/websocket`;
    // 没有 scheme 的地址会让原生 WebSocketModule 直接抛红屏，这里先挡一层
    if (!/^wss?:\/\//.test(url)) {
      managedStore.set({ status: '房间服务地址无效，请检查上游地址。' });
      return;
    }
    let socket: WebSocket;
    try {
      // Origin 白名单在服务端校验，缺头直接 403
      socket = new RNWebSocket(url, null, { headers: { Origin: WEB_ORIGIN } });
    } catch {
      managedStore.set({ status: '无法建立房间连接。' });
      this.scheduleRetry(gen);
      return;
    }
    this.socket = socket;

    this.connectTimer = setTimeout(() => {
      if (gen === this.generation && !this.ready) {
        try {
          socket.close(1013, 'Authentication timeout');
        } catch {
          /* 忽略 */
        }
      }
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (gen !== this.generation) return;
      socket.send(
        JSON.stringify({
          type: 'auth',
          requestId: randomId(),
          accessToken: token,
          ...(this.loaded && this.syncedSeq ? { afterSeq: this.syncedSeq } : {}),
        }),
      );
    };

    socket.onmessage = (event) => {
      if (gen !== this.generation) return;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.receive(data);
    };

    socket.onclose = (event) => {
      if (gen !== this.generation) return;
      this.teardownSocket();
      if (this.stopped) return;
      if (event.code === 4003) {
        this.stopped = true;
        managedStore.set({ status: '已失去房间访问权限。', ready: false });
        return;
      }
      if (event.code === 4001) {
        managedStore.set({ ready: false, status: '登录已过期，正在重连…' });
      } else {
        managedStore.set({ ready: false });
      }
      this.scheduleRetry(gen);
    };

    socket.onerror = () => {
      /* onclose 会跟着来 */
    };
  }

  private receive(data: Record<string, unknown>): void {
    const type = data.type;
    if (type === 'ready' || type === 'room:visibility-required') {
      this.settleConnect();
      this.ready = type === 'ready';
      this.expiresAt = Number(data.authExpiresAt) || 0;
      const required = type === 'room:visibility-required';
      const user = data.user as { id?: string } | undefined;
      const room = data.room as RoomSummary | undefined;
      managedStore.set({
        ready: !required,
        userId: user?.id ?? '',
        room: room ?? managedStore.getState().room,
        role: (data.role as RoomRole) ?? null,
        status: required ? '请先确认房间显示规则' : '',
        visibility: typeof data.visibility === 'string' ? (data.visibility as RoomVisibility) : null,
        visibilityRequired: required,
      });
      if (required) {
        this.messages.clear();
        this.pending.clear();
        this.loaded = false;
        this.syncedSeq = 0;
        this.moreBefore = false;
        this.push();
      }
      this.mergeMembers(data);
      if (Array.isArray(data.messages)) {
        const initial = !this.loaded;
        const list = data.messages as RoomMessage[];
        if (initial) {
          this.syncedSeq = list.length ? list[0].seq - 1 : 0;
          this.moreBefore = (list[0]?.seq ?? 0) > 1;
          this.loaded = true;
        }
        this.merge(list);
        if (typeof data.latestSeq === 'number') this.latestSeq = data.latestSeq;
      }
      this.armLease();
      this.push();
      return;
    }

    if (type === 'message' || type === 'ack') {
      const message = data.message as RoomMessage | undefined;
      if (message) {
        this.merge([message]);
        this.pending.delete(message.clientMessageId);
        this.echoes.delete(message.clientMessageId);
        if (message.seq > this.latestSeq) this.latestSeq = message.seq;
        if (this.loaded && this.syncedSeq < this.latestSeq) void this.syncForward();
        this.push();
      }
      return;
    }

    if (type === 'presence') {
      if (Array.isArray(data.online)) this.online = data.online.map(String);
      this.mergeMembers(data);
      this.push();
      return;
    }

    if (type === 'changed') {
      const room = data.room as RoomSummary | undefined;
      if (room && room.revision >= (managedStore.getState().room?.revision ?? 0)) {
        managedStore.set({ room, role: room.ownerId === managedStore.getState().userId ? 'owner' : 'member' });
      }
      return;
    }

    if (type === 'room:visibility') {
      const visibility = data.visibility;
      if (typeof visibility === 'string' && data.userId === managedStore.getState().userId) {
        managedStore.set({
          visibility: visibility as RoomVisibility,
          visibilityRequired: false,
          ready: true,
          status: '',
        });
        void this.loadInitial();
      }
      return;
    }

    if (type === 'error') {
      const requestId = typeof data.requestId === 'string' ? data.requestId : '';
      const error = new RoomError(
        typeof data.code === 'string' ? data.code : 'rooms_unavailable',
        0,
        typeof data.retryAfter === 'number' ? data.retryAfter : undefined,
      );
      const pending = requestId ? this.requests.get(requestId) : undefined;
      if (pending) {
        clearTimeout(pending.timer);
        this.requests.delete(requestId);
        pending.reject(error);
      }
      if (this.pending.delete(requestId)) {
        this.echoes.delete(requestId);
        this.push();
      }
      managedStore.set({ status: error.message });
      return;
    }

    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    const pending = requestId ? this.requests.get(requestId) : undefined;
    if (pending) {
      clearTimeout(pending.timer);
      this.requests.delete(requestId);
      pending.resolve(data);
    }
  }

  /** 确认显示规则后补一次历史（服务端在 visibility-required 帧里不带消息）。 */
  private async loadInitial(): Promise<void> {
    try {
      const value = (await this.request('history', {})) as {
        messages?: RoomMessage[];
        more?: boolean;
        latestSeq?: number;
      };
      const list = value.messages ?? [];
      this.syncedSeq = list.length ? list[0].seq - 1 : 0;
      this.moreBefore = list.length ? list[0].seq > 1 : false;
      this.loaded = true;
      if (typeof value.latestSeq === 'number') this.latestSeq = value.latestSeq;
      this.merge(list);
      this.push();
    } catch {
      /* 状态行已提示 */
    }
  }

  private mergeMembers(data: Record<string, unknown>): void {
    if (Array.isArray(data.members)) {
      this.memberCount = (data.members as Array<{ status?: string }>).filter(
        (member) => member?.status === 'active',
      ).length;
    }
    if (Array.isArray(data.online)) this.online = data.online.map(String);
  }

  /** 断线补齐：把 afterSeq 到 latestSeq 之间的消息拉回来。 */
  private syncForward(): Promise<void> {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      for (let page = 0; page < 20; page += 1) {
        if (this.syncedSeq >= this.latestSeq) break;
        const value = (await this.request('history', { afterSeq: this.syncedSeq })) as {
          messages?: RoomMessage[];
          latestSeq?: number;
        };
        this.merge(value.messages ?? []);
        if (typeof value.latestSeq === 'number') this.latestSeq = value.latestSeq;
        this.push();
        if (!value.messages?.length) break;
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        this.syncing = null;
      });
    return this.syncing;
  }

  private request(type: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const requestId = randomId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(requestId);
        reject(new RoomError('rooms_unavailable'));
      }, CONNECT_TIMEOUT_MS);
      this.requests.set(requestId, { resolve, reject, timer });
      if (!this.socket || this.socket.readyState !== 1) {
        clearTimeout(timer);
        this.requests.delete(requestId);
        reject(new RoomError('rooms_unavailable'));
        return;
      }
      this.socket.send(JSON.stringify({ ...input, type, requestId }));
    });
  }

  // --- 租约 / 重连 --------------------------------------------------------

  private armLease(): void {
    this.clearTimers();
    if (!this.expiresAt) return;
    this.renewTimer = setTimeout(
      () => this.renew(),
      Math.max(1000, this.expiresAt - Date.now() - RENEW_MARGIN_MS),
    );
    this.leaseTimer = setTimeout(
      () => {
        if (this.socket) {
          try {
            this.socket.close(4001, 'Lease expired');
          } catch {
            /* 忽略 */
          }
        }
      },
      Math.max(0, this.expiresAt - Date.now()),
    );
  }

  private renew(): void {
    if (!this.socket || this.socket.readyState !== 1) return;
    void (async () => {
      const token = await sekaiPass.accessToken();
      if (!token || !this.socket || this.socket.readyState !== 1) return;
      this.socket.send(JSON.stringify({ type: 'auth', requestId: randomId(), accessToken: token }));
    })();
  }

  private scheduleRetry(gen: number): void {
    if (this.stopped || gen !== this.generation) return;
    const delay = Math.min(MAX_RETRY_MS, 1000 * 2 ** this.attempt);
    this.attempt += 1;
    managedStore.set({ status: `连接断开，${Math.round(delay / 1000)} 秒后重连…` });
    this.retryTimer = setTimeout(() => void this.connect(gen), delay);
  }

  private canSend(): boolean {
    return this.ready && this.expiresAt > Date.now();
  }

  private merge(list: RoomMessage[]): void {
    for (const message of list) {
      if (!message || typeof message.seq !== 'number') continue;
      this.messages.set(message.seq, message);
      if (message.seq > this.latestSeq) this.latestSeq = message.seq;
    }
    while (this.messages.has(this.syncedSeq + 1)) this.syncedSeq += 1;
  }

  private settleConnect(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.attempt = 0;
  }

  private teardownSocket(): void {
    this.clearTimers();
    this.socket = null;
    this.ready = false;
    for (const [, pending] of this.requests) {
      clearTimeout(pending.timer);
      pending.reject(new RoomError('rooms_unavailable'));
    }
    this.requests.clear();
  }

  private teardown(): void {
    const socket = this.socket;
    this.teardownSocket();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    try {
      socket?.close(1000);
    } catch {
      /* 忽略 */
    }
  }

  private clearTimers(): void {
    for (const timer of [this.connectTimer, this.renewTimer, this.leaseTimer]) {
      if (timer) clearTimeout(timer);
    }
    this.connectTimer = null;
    this.renewTimer = null;
    this.leaseTimer = null;
  }

  private resetState(): void {
    this.messages.clear();
    this.echoes.clear();
    this.pending.clear();
    this.requests.clear();
    this.loaded = false;
    this.syncedSeq = 0;
    this.latestSeq = 0;
    this.moreBefore = false;
    this.ready = false;
    this.expiresAt = 0;
    this.attempt = 0;
    this.online = [];
    this.memberCount = 0;
  }

  private push(): void {
    managedStore.set({
      messages: [...this.messages.values()].sort((a, b) => a.seq - b.seq),
      echoes: [...this.echoes.values()],
      pending: [...this.pending],
      moreBefore: this.moreBefore,
      online: this.online.length,
      members: this.memberCount,
    });
  }
}

export const managedRoom = new ManagedRoomSession();
