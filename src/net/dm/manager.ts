/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 私信管理器：移植上游 nightcord/js/services/direct-messages.js（fedadd2 语义）。
 *
 * 与房间链路正交——不走「一房间一条 WS」：
 *   - 读写全走 REST /api/dm/*（Bearer = SEKAI Pass access token）
 *   - 事件走每账号一条 WS /api/dm/events?account=<id>，只推元数据
 *   - 正文按需 HTTP 分页（成本优化核心）
 *
 * 租期 5 分钟、到期前 60s 重发 auth 续租；revision 缺口触发全量 sync。
 * 消息用 clientMessageId 幂等（服务端 UNIQUE(sender_id, client_id)）。
 */

import { WEB_ORIGIN, type Settings } from '../../config';
import * as sekaiPass from '../sekai-pass';
import { dmStore } from './store';
import {
  DmError,
  dmErrorMessage,
  type DmChangedFrame,
  type DmConversation,
  type DmCreateResult,
  type DmHistoryPage,
  type DmListPage,
  type DmMessage,
  type DmMode,
  type DmReadyFrame,
  mergeConversation,
} from './types';

const RENEW_MARGIN_MS = 60_000;
const LEASE_FLOOR_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const READ_DEBOUNCE_MS = 350;
const REQUEST_TIMEOUT_MS = 15_000;

type AuthUser = { id: string; authenticated: boolean };

/** 可注入，便于 node 单测不碰真网/真原生。 */
export type DmDeps = {
  fetcher?: typeof fetch;
  createSocket?: (url: string) => WebSocket;
  getAccessToken?: (force?: boolean) => Promise<string | null>;
  /** 当前登录身份；null = 未登录 */
  getAuthUser?: () => AuthUser | null;
  now?: () => number;
};

function defaultHttpBase(upstreamOrigin: string): string {
  return upstreamOrigin.replace(/^ws/, 'http').replace(/\/$/, '');
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `dm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class DirectMessageManager {
  private base = '';
  private generation = 0;
  private mode: DmMode = 'off';
  private ready = false;
  private user: AuthUser | null = null;

  private conversations = new Map<string, DmConversation>();
  private messages = new Map<string, DmMessage[]>();
  private moreBefore = new Map<string, boolean>();
  private syncedSeq = new Map<string, number>();
  private pending = new Map<string, DmMessage[]>();
  private loading = new Map<string, Promise<void>>();
  private readPending = new Map<string, number>();
  private readTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; resolve: () => void; promise: Promise<void> }
  >();
  private reading = new Map<string, Promise<void>>();

  private socket: WebSocket | null = null;
  private connecting: Promise<void> | null = null;
  private authWork: { socket: WebSocket; promise: Promise<void> } | null = null;
  private syncing: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private leaseTimer: ReturnType<typeof setTimeout> | null = null;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private expiresAt = 0;
  private socketRevision: number | null = null;
  private stopped = true;

  private deps: DmDeps;
  private settings: Settings | null = null;

  constructor(deps: DmDeps = {}) {
    this.deps = deps;
  }

  // --- 生命周期 -----------------------------------------------------------

  /** 接上设置；direct + 已登录才连事件 WS。中继模式没有 DM。 */
  start(settings: Settings): void {
    this.settings = settings;
    this.base = defaultHttpBase(settings.upstreamOrigin) + '/api/dm';
    this.stopped = false;
    void this.configure();
    void this.syncAuth();
  }

  stop(): void {
    this.stopped = true;
    this.reset();
    this.settings = null;
  }

  /** 登录态变化（订阅 sekaiPass.subscribe 转发）。 */
  async syncAuth(): Promise<void> {
    if (this.stopped) return;
    let next: AuthUser | null = null;
    if (this.deps.getAuthUser) {
      const custom = this.deps.getAuthUser();
      next = custom?.authenticated && custom.id ? custom : null;
    } else {
      const auth = sekaiPass.current();
      next = auth.authenticated && auth.sub ? { id: `sekai:${auth.sub}`, authenticated: true } : null;
    }
    if (!next?.id) {
      this.reset();
      return;
    }
    if (this.user?.id === next.id) {
      this.user = next;
      return;
    }
    // 首次从「未登录 → 已登录」不整表清空：start() 与 open() 可能并发，
    // 这里 reset 会把 generation 抬掉、在途 history 变 stale_session（真机红屏实锤）。
    // 只有换账号（已有 user 且 id 不同）才需要清会话缓存。
    if (this.user) {
      this.reset();
    }
    this.user = next;
    await this.configure();
    if (!this.stopped && this.mode !== 'off') void this.connect();
    this.pushState();
  }

  private reset(): void {
    this.generation += 1;
    this.disconnect();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    for (const task of this.readTimers.values()) {
      clearTimeout(task.timer);
      task.resolve();
    }
    this.readTimers.clear();
    this.readPending.clear();
    this.reading.clear();
    this.user = null;
    this.ready = false;
    this.socketRevision = null;
    this.conversations.clear();
    this.messages.clear();
    this.syncedSeq.clear();
    this.moreBefore.clear();
    this.pending.clear();
    this.loading.clear();
    this.syncing = null;
    dmStore.reset();
  }

  private async configure(): Promise<void> {
    if (!this.base) return;
    try {
      // 上游 chat.ts 对全部 /api/dm/*（含 /config）校验 Origin 白名单，缺头直接 403
      const response = await this.fetcher(this.base + '/config', {
        method: 'GET',
        headers: { Origin: WEB_ORIGIN },
      });
      const config = (await response.json()) as { mode?: string };
      this.mode = response.ok && (config.mode === 'on' || config.mode === 'read-only') ? config.mode : 'off';
    } catch {
      this.mode = 'off';
    }
    dmStore.set({ mode: this.mode });
  }

  // --- HTTP ---------------------------------------------------------------

  private async token(gen: number, force = false): Promise<string> {
    const get = this.deps.getAccessToken ?? sekaiPass.accessToken;
    const token = await get(force);
    if (gen !== this.generation) throw new DmError('stale_session');
    if (!token) throw new DmError('login_required');
    return token;
  }

  private fetcher(url: string, init: RequestInit & { method: string }): Promise<Response> {
    const doFetch = this.deps.fetcher ?? fetch;
    return doFetch(url, init);
  }

  private async call<T>(path: string, data?: Record<string, unknown>, gen = this.generation): Promise<T> {
    const token = await this.token(gen);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetcher(this.base + path, {
        method: data === undefined ? 'GET' : 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: WEB_ORIGIN,
          ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      const value = (await response.json()) as T & { code?: string };
      if (gen !== this.generation) throw new DmError('stale_session');
      if (!response.ok) throw new DmError(value.code || 'dm_unavailable', response.status);
      return value;
    } finally {
      clearTimeout(timer);
    }
  }

  // --- 会话列表 / 快照 -----------------------------------------------------

  private put(conversation: DmConversation, revision = 0): DmConversation {
    const previous = this.conversations.get(conversation.id);
    const next = mergeConversation(previous, conversation, revision);
    this.conversations.set(next.id, next);
    if (next.hidden) {
      this.messages.delete(next.id);
      this.syncedSeq.delete(next.id);
    }
    return next;
  }

  private pushState(): void {
    const activeId = dmStore.getState().activeId;
    const active = activeId ? this.messages.get(activeId) || [] : [];
    const moreBefore = activeId ? this.moreBefore.get(activeId) !== false : false;
    dmStore.set({
      mode: this.mode,
      ready: this.ready,
      conversations: [...this.conversations.values()].sort(
        (a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id),
      ),
      messages: active,
      moreBefore,
    });
  }

  async sync(): Promise<void> {
    if (this.syncing) return this.syncing;
    const gen = this.generation;
    const promise = (async () => {
      let cursor = '';
      do {
        const result = await this.call<DmListPage>(
          '/conversations' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
          undefined,
          gen,
        );
        for (const conversation of result.conversations) this.put(conversation, result.revision);
        cursor = result.next || '';
      } while (cursor && gen === this.generation);
      this.pushState();
    })();
    this.syncing = promise;
    try {
      await promise;
    } finally {
      if (this.syncing === promise) this.syncing = null;
    }
  }

  private async refresh(id: string, silent = true): Promise<void> {
    const value = await this.call<{ conversation: DmConversation; revision: number }>(
      `/conversations/${id}`,
      undefined,
    );
    this.changed(value.conversation, value.revision, silent);
  }

  private changed(snapshot: DmConversation, revision: number, silent = true): DmConversation {
    const previous = this.conversations.get(snapshot.id);
    const conversation = this.put(snapshot, revision);
    this.pushState();
    // 非静默且 incoming 增加 = 有新消息；UI 侧再决定要不要提醒
    if (!silent && this.ready && !conversation.hidden && conversation.incoming > (previous?.incoming || 0)) {
      // 预留：本地通知可挂这里（范围外 = 后台推送）
    }
    return conversation;
  }

  /**
   * 正在打开的会话：本地最高 seq < 服务端 lastSeq 时按 after 分页补齐。
   * dm:changed 只推元数据，不补这一步对话界面就不会自己长新消息。
   */
  private async pullActiveIfBehind(conversationId: string): Promise<void> {
    const activeId = dmStore.getState().activeId;
    if (!activeId || activeId !== conversationId) return;
    const conversation = this.conversations.get(conversationId);
    if (!conversation || conversation.hidden) return;
    const local = this.messages.get(conversationId) || [];
    const localMax = local.at(-1)?.seq ?? 0;
    if (conversation.lastSeq <= localMax) return;
    try {
      await this.history(conversationId, false);
    } catch {
      /* 下次事件或重连再补 */
    }
  }

  // --- 事件 WS -------------------------------------------------------------

  private async connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    const work = this.openConnection();
    this.connecting = work;
    try {
      await work;
    } finally {
      if (this.connecting === work) this.connecting = null;
    }
  }

  private disconnect(): void {
    const socket = this.socket;
    this.socket = null;
    if (this.leaseTimer) clearTimeout(this.leaseTimer);
    if (this.authTimer) clearTimeout(this.authTimer);
    this.leaseTimer = null;
    this.authTimer = null;
    this.authWork = null;
    this.expiresAt = 0;
    this.ready = false;
    try {
      socket?.close();
    } catch {
      /* already closed */
    }
  }

  private async openConnection(): Promise<void> {
    if (!this.user || this.mode === 'off' || this.stopped) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.disconnect();
    const gen = this.generation;
    dmStore.set({ status: '正在连接私信…' });
    try {
      const token = await this.token(gen);
      const url =
        this.base.replace(/^http/, 'ws') + '/events?account=' + encodeURIComponent(this.user.id);
      const socket = this.createSocket(url);
      this.socket = socket;
      this.authWork = null;
      this.socketRevision = null;
      const current = () => gen === this.generation && socket === this.socket;

      this.leaseTimer = setTimeout(() => {
        if (current()) this.reconnect();
      }, 20_000);

      socket.onopen = () => {
        if (!current()) return;
        this.authWork = { socket, promise: Promise.resolve() };
        try {
          socket.send(JSON.stringify({ type: 'auth', accessToken: token }));
        } catch {
          /* close 会接手 */
        }
      };

      socket.onmessage = (event) => {
        if (!current()) return;
        void this.handleSocketMessage(socket, String(event.data), gen);
      };

      socket.onclose = () => {
        if (!current()) return;
        this.reconnect();
      };

      socket.onerror = () => {
        /* close 驱动重试；HTTP 历史仍可用 */
      };
    } catch (error) {
      if (gen === this.generation && this.user) this.reconnect(error);
    }
  }

  private createSocket(url: string): WebSocket {
    if (this.deps.createSocket) return this.deps.createSocket(url);
    // RN WebSocket 支持第三参 headers（Origin 白名单校验）；DOM 类型只认两参
    const RNWebSocket = WebSocket as unknown as {
      new (url: string, protocols?: string | null, options?: { headers?: Record<string, string> }): WebSocket;
    };
    return new RNWebSocket(url, null, { headers: { Origin: WEB_ORIGIN } });
  }

  private async handleSocketMessage(socket: WebSocket, raw: string, gen: number): Promise<void> {
    const current = () => gen === this.generation && socket === this.socket;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      if (current()) this.reconnect();
      return;
    }
    try {
      if (data.type === 'dm:ready') {
        const ready = data as unknown as DmReadyFrame;
        this.authWork = null;
        if (ready.user?.id && this.user && ready.user.id !== this.user.id) {
          this.reset();
          dmStore.set({ error: '登录已失效，请重新登录 SEKAI Pass。' });
          return;
        }
        this.mode = ready.mode;
        this.expiresAt = ready.expiresAt;
        if (this.leaseTimer) clearTimeout(this.leaseTimer);
        this.leaseTimer = setTimeout(
          () => {
            if (current()) this.reconnect();
          },
          Math.max(0, ready.expiresAt - this.now()),
        );
        if (this.authTimer) clearTimeout(this.authTimer);
        this.authTimer = setTimeout(
          () => {
            if (current()) void this.renew();
          },
          Math.max(LEASE_FLOOR_MS, ready.expiresAt - this.now() - RENEW_MARGIN_MS),
        );
        const needsSync = this.socketRevision === null || this.socketRevision < ready.revision;
        this.socketRevision = Math.max(this.socketRevision || 0, ready.revision);
        if (needsSync) {
          try {
            await this.sync();
          } catch (error) {
            this.socketRevision = null;
            throw error;
          }
        }
        if (!current()) return;
        this.reconnectAttempt = 0;
        this.ready = true;
        dmStore.set({
          mode: this.mode,
          ready: true,
          status: this.mode === 'read-only' ? '私信当前只读' : '',
          error: '',
        });
        void this.flushReads();
        this.pushState();
      } else if (data.type === 'dm:changed') {
        const changed = data as unknown as DmChangedFrame;
        const gap =
          this.socketRevision !== null && changed.revision > this.socketRevision + 1;
        if (this.socketRevision !== null) {
          this.socketRevision = Math.max(this.socketRevision, changed.revision);
        }
        if (changed.conversation) {
          this.changed(changed.conversation, changed.revision, changed.silent);
        } else {
          await this.refresh(changed.id, changed.silent);
        }
        // 事件只带元数据；正在看的会话若 lastSeq 变大，立刻补拉正文
        await this.pullActiveIfBehind(changed.id);
        if (gap) {
          if (this.syncing) await this.syncing;
          if (!current()) return;
          await this.sync();
          await this.pullActiveIfBehind(changed.id);
        }
      } else if (data.type === 'dm:error') {
        this.authWork = null;
        const code = String((data as { code?: string }).code || '');
        if (code === 'login_required') {
          this.reset();
          dmStore.set({ error: '登录已失效，请重新登录 SEKAI Pass。' });
        } else {
          dmStore.set({ status: '', error: dmErrorMessage(code) });
        }
      }
    } catch (error) {
      if (current()) this.reconnect(error);
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private reconnect(error?: unknown): void {
    this.disconnect();
    dmStore.set({
      status: error instanceof Error ? error.message : '私信连接中断，正在重连…',
    });
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delay = Math.min(MAX_RETRY_MS, 1000 * 2 ** Math.min(this.reconnectAttempt++, 5));
    const jitter = delay * (0.75 + Math.random() * 0.25);
    this.retryTimer = setTimeout(() => void this.connect(), jitter);
  }

  private renew(): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return;
    if (this.authWork?.socket === socket) return;
    const gen = this.generation;
    const work = { socket, promise: Promise.resolve() };
    work.promise = (async () => {
      try {
        const token = await this.token(gen);
        if (gen === this.generation && this.socket === socket && socket.readyState === 1) {
          socket.send(JSON.stringify({ type: 'auth', accessToken: token }));
        }
      } catch {
        if (gen === this.generation && this.socket === socket) socket.close();
      }
    })();
    this.authWork = work;
  }

  /** 回前台 / 网络恢复时调用：租期将尽则续，已过期则重连。 */
  resume(): void {
    if (!this.user || this.mode === 'off' || this.stopped) return;
    if (this.expiresAt && this.now() >= this.expiresAt) {
      void this.connect();
      return;
    }
    if (this.socket?.readyState === 0) return;
    if (!this.socket || this.socket.readyState !== 1) {
      if (!this.retryTimer) void this.connect();
      return;
    }
    if (this.expiresAt - this.now() > RENEW_MARGIN_MS) return;
    this.renew();
  }

  // --- 会话操作 -----------------------------------------------------------

  /**
   * 建会话。sourceType:
   *   - 'friend'  好友关系（不需要共同房间）
   *   - 'managed' 房间大厅里的用户房，sourceRoom 必须是 r_<32hex>
   *   - 省略      旧房间协议，sourceRoom 是官方频道名或 64 位 hex 私密房
   */
  async create(
    peerId: string,
    sourceRoom = '',
    sourceType?: 'friend' | 'managed',
  ): Promise<DmConversation> {
    const value = await this.call<DmCreateResult>('/conversations', {
      peerId,
      ...(sourceRoom ? { sourceRoom } : {}),
      ...(sourceType ? { sourceType } : {}),
    });
    const conversation = this.put(value.conversation, value.revision);
    this.pushState();
    return conversation;
  }

  async action(
    id: string,
    action: 'accept' | 'reject' | 'refuse' | 'hide' | 'sync' | 'read',
    data: Record<string, unknown> = {},
  ): Promise<DmConversation> {
    const value = await this.call<{ conversation: DmConversation; revision: number }>(
      `/conversations/${id}/${action}`,
      data,
    );
    const conversation = this.put(value.conversation, value.revision);
    this.pushState();
    return conversation;
  }

  async open(id: string): Promise<void> {
    dmStore.set({ activeId: id, error: '' });
    const conversation = this.conversations.get(id);
    if (conversation?.hidden) {
      // 隐藏会话仍可打开（恢复显示后由 UI 处理）；先拉元数据
      try {
        await this.refresh(id, true);
      } catch {
        /* 列表里可能已有 */
      }
    }
    try {
      await this.history(id, false);
      this.pushState();
    } catch (error) {
      // stale_session 等不要炸成 uncaught；UI 用 error 文案提示可重试
      if (error instanceof DmError && error.code === 'stale_session') {
        // generation 刚换过（登录态/生命周期重启）：用当前代再拉一次
        try {
          await this.history(id, false);
          this.pushState();
          return;
        } catch (retry) {
          dmStore.set({
            error: retry instanceof DmError ? retry.message : '加载消息失败，请重试。',
          });
          return;
        }
      }
      dmStore.set({
        error: error instanceof DmError ? error.message : '加载消息失败，请重试。',
      });
    }
  }

  close(): void {
    dmStore.set({ activeId: '', messages: [], moreBefore: false });
  }

  /**
   * 历史分页。older=true 往更早；否则补最新（含 after 游标续拉）。
   * 对齐上游 DirectMessageManager.history。
   */
  async history(id: string, older: boolean): Promise<void> {
    const key = `${id}:${older ? 1 : 0}`;
    if (this.loading.has(key)) return this.loading.get(key);
    const conversation = this.conversations.get(id);
    const localMax = (this.messages.get(id) || []).at(-1)?.seq ?? 0;
    // 只有「本地确实齐了」才跳过：syncedSeq 可能被空页推成 0，不能拿它当已有正文
    if (
      !older &&
      this.syncedSeq.has(id) &&
      localMax > 0 &&
      (this.syncedSeq.get(id) || 0) >= (conversation?.lastSeq || 0) &&
      localMax >= (conversation?.lastSeq || 0)
    ) {
      return;
    }
    const gen = this.generation;
    const holder: { promise?: Promise<void> } = {};
    const promise = (async () => {
      dmStore.set({ loadingHistory: true });
      try {
        const existing = this.messages.get(id) || [];
        let after: number | null = !older && this.syncedSeq.has(id) ? this.syncedSeq.get(id)! : null;
        const before: number | null = older && existing.length ? existing[0].seq : null;
        for (;;) {
          const query =
            before !== null
              ? `?before=${before}`
              : after !== null
                ? `?after=${after}`
                : '';
          const result = await this.call<DmHistoryPage>(
            `/conversations/${id}/messages${query}`,
            undefined,
            gen,
          );
          if (gen !== this.generation || this.conversations.get(id)?.hidden) return;
          this.put(result.conversation);
          const combined = new Map((this.messages.get(id) || []).map((m) => [m.seq, m]));
          for (const message of result.messages) combined.set(message.seq, message);
          const sorted = [...combined.values()].sort((a, b) => a.seq - b.seq);
          this.messages.set(id, sorted);
          if (before === null) {
            this.syncedSeq.set(
              id,
              Math.max(this.syncedSeq.get(id) || 0, result.messages.at(-1)?.seq || 0),
            );
          }
          if (before !== null || after === null) {
            this.moreBefore.set(id, !!result.more);
            break;
          }
          if (!result.more || !result.messages.length) {
            this.moreBefore.set(id, false);
            break;
          }
          after = result.messages.at(-1)!.seq;
          if (gen !== this.generation) return;
        }
        this.pushState();
      } finally {
        if (holder.promise && this.loading.get(key) === holder.promise) this.loading.delete(key);
        if (gen === this.generation) dmStore.set({ loadingHistory: false });
      }
    })();
    holder.promise = promise;
    this.loading.set(key, promise);
    return promise;
  }

  /**
   * 发送。clientMessageId 幂等；失败保留 pending 供重试。
   * state=none 时首条 = 请求（pending），双方在 accept 前都不能继续发。
   */
  async send(id: string, payload: { kind?: 'text' | 'sticker'; text: string; replyTo?: number }): Promise<void> {
    if (!this.user) throw new DmError('login_required');
    const gen = this.generation;
    const item: DmMessage = {
      seq: 0,
      senderId: this.user.id,
      clientMessageId: randomId(),
      timestamp: this.now(),
      kind: payload.kind || 'text',
      text: payload.text,
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
    };
    const list = this.pending.get(id) || [];
    list.push(item);
    this.pending.set(id, list);
    dmStore.set({ sending: [...this.sendingList(), item.clientMessageId], error: '' });
    try {
      const value = await this.call<DmHistoryPage>(`/conversations/${id}/messages`, {
        kind: item.kind,
        text: item.text,
        clientMessageId: item.clientMessageId,
        ...(item.replyTo ? { replyTo: item.replyTo } : {}),
      }, gen);
      this.put(value.conversation, value.revision);
      if (value.message) {
        const messages = new Map((this.messages.get(id) || []).map((m) => [m.seq, m]));
        messages.set(value.message.seq, value.message);
        this.messages.set(id, [...messages.values()].sort((a, b) => a.seq - b.seq));
        if (this.syncedSeq.has(id)) {
          let seq = this.syncedSeq.get(id)!;
          while (messages.has(seq + 1)) seq++;
          this.syncedSeq.set(id, seq);
        }
      }
      this.pending.set(id, (this.pending.get(id) || []).filter((entry) => entry !== item));
      this.pushState();
    } catch (error) {
      if (gen !== this.generation) return;
      // 保留 pending 供 UI 显示失败重试
      dmStore.set({
        error: error instanceof DmError ? error.message : '发送失败，请重试。',
      });
      throw error;
    } finally {
      if (gen === this.generation) {
        dmStore.set({ sending: this.sendingList().filter((s) => s !== item.clientMessageId) });
      }
    }
  }

  /** 重试失败的发送（同一 clientMessageId）。 */
  async retrySend(id: string, clientMessageId: string): Promise<void> {
    const item = (this.pending.get(id) || []).find((m) => m.clientMessageId === clientMessageId);
    if (!item) return;
    // 从 pending 摘掉再走 send 会换新 id——直接内部重投
    const gen = this.generation;
    try {
      const value = await this.call<DmHistoryPage>(`/conversations/${id}/messages`, {
        kind: item.kind,
        text: item.text,
        clientMessageId: item.clientMessageId,
        ...(item.replyTo ? { replyTo: item.replyTo } : {}),
      }, gen);
      this.put(value.conversation, value.revision);
      if (value.message) {
        const messages = new Map((this.messages.get(id) || []).map((m) => [m.seq, m]));
        messages.set(value.message.seq, value.message);
        this.messages.set(id, [...messages.values()].sort((a, b) => a.seq - b.seq));
      }
      this.pending.set(id, (this.pending.get(id) || []).filter((entry) => entry !== item));
      this.pushState();
    } catch (error) {
      if (gen !== this.generation) return;
      dmStore.set({ error: error instanceof DmError ? error.message : '发送失败，请重试。' });
      throw error;
    }
  }

  private sendingList(): string[] {
    const out: string[] = [];
    for (const list of this.pending.values()) {
      for (const item of list) out.push(item.clientMessageId);
    }
    return out;
  }

  // --- 已读（350ms 防抖合并，对齐上游）------------------------------------

  async read(id: string, seq: number): Promise<void> {
    const conversation = this.conversations.get(id);
    if (
      !conversation ||
      conversation.hidden ||
      seq <= (conversation.readSeq || 0) ||
      conversation.incoming <= (conversation.readIncoming || 0)
    ) {
      return;
    }
    this.readPending.set(id, Math.max(seq, this.readPending.get(id) || 0));
    if (this.reading.has(id)) return this.reading.get(id);
    if (this.readTimers.has(id)) return this.readTimers.get(id)!.promise;
    let resolveTask!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveTask = resolve;
    });
    const timer = setTimeout(() => {
      void this.flushRead(id).catch(() => {});
    }, READ_DEBOUNCE_MS);
    this.readTimers.set(id, { timer, resolve: resolveTask, promise });
    return promise;
  }

  private async flushRead(id: string): Promise<void> {
    if (this.reading.has(id)) return this.reading.get(id);
    const task = this.readTimers.get(id);
    const gen = this.generation;
    if (task) {
      clearTimeout(task.timer);
      this.readTimers.delete(id);
    }
    const promise = (async () => {
      while (gen === this.generation && this.readPending.has(id)) {
        const seq = this.readPending.get(id)!;
        const conversation = this.conversations.get(id);
        if (
          !conversation ||
          conversation.hidden ||
          seq <= (conversation.readSeq || 0) ||
          conversation.incoming <= (conversation.readIncoming || 0)
        ) {
          this.readPending.delete(id);
          break;
        }
        await this.action(id, 'read', { seq });
        if (gen !== this.generation) return;
        if ((this.readPending.get(id) || 0) <= seq) this.readPending.delete(id);
      }
    })();
    this.reading.set(id, promise);
    try {
      await promise;
      task?.resolve();
    } finally {
      if (this.reading.get(id) === promise) this.reading.delete(id);
    }
  }

  flushReads(): Promise<void> {
    return Promise.allSettled([...this.readPending.keys()].map((id) => this.flushRead(id))).then(
      () => undefined,
    );
  }

  // --- 测试/调试用的只读视图 -----------------------------------------------

  getConversations(): DmConversation[] {
    return [...this.conversations.values()];
  }

  getMessages(id: string): DmMessage[] {
    return this.messages.get(id) || [];
  }

  getMode(): DmMode {
    return this.mode;
  }

  isReady(): boolean {
    return this.ready;
  }
}

/** 全局单例（App 挂载时 start/stop）。 */
export const dmManager = new DirectMessageManager();
