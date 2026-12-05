/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { parseAuth, type Settings } from '../config';
import * as nativeRelay from '../../modules/relay-service';
import { isMentioned } from '../sekai/mention.ts';
import {
  addOutbox,
  countUnread,
  getLastSeq,
  getReadSeq,
  insertMessages,
  listMessages,
  listOutbox,
  messagesSince,
  removeOutbox,
  setLastSeq,
  setReadSeq,
  type StoredMessage,
} from '../db';
import { getViewingRoom, notifyMessage } from '../notify';
import { chatStore } from '../store';
import { subscribeRoom, type MessagePayload, type RelayFrame, type WireMessage } from './rest';

const HEARTBEAT_MS = 25_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** 超过这个时长没收到任何帧就主动重连（中继每 25s 回一次 pong）。 */
const SILENCE_LIMIT_MS = 75_000;

export class RelayClient {
  private ws: WebSocket | null = null;
  private settings: Settings | null = null;
  private rooms: string[] = [];
  private identity = '';
  /** 当前上游地址：本地消息按它分区，换上游不清数据 */
  private source = '';
  private stopped = true;
  private attempt = 0;
  private lastFrameAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** 有原生前台服务时，连接与通知都在原生层，JS 只消费帧。 */
  private useNative = nativeRelay.isAvailable;
  private nativeSubscriptions: Array<() => void> = [];

  /** 建立连接并订阅 settings.rooms；当前打开的是 settings.room。 */
  /**
   * 中继模式没有在线列表：relay/src/relay.mjs 只把 message|state|identity|error-frame
   * 转发给设备，上游的 joined/quit 在那一层就被丢掉了。要让中继也支持，
   * 得先改 Shadow 的帧转发策略 —— 记在 docs/QUIRKS.md 里，本版不做。
   */
  connect(settings: Settings): void {
    this.disconnect();
    this.settings = settings;
    this.source = settings.relayUrl;
    this.rooms = [...settings.rooms];
    this.stopped = false;
    this.attempt = 0;

    chatStore.set({
      rooms: this.rooms,
      activeRoom: settings.room,
      messages: [],
      pending: [],
      unread: {},
      mentions: {},
    });
    void (async () => {
      await this.loadRoom(settings.room);
      await this.refreshUnread();
      if (this.useNative) await this.startNative(settings);
    })();
    if (!this.useNative) this.open();
  }

  disconnect(): void {
    this.stopped = true;
    this.clearTimers();
    for (const unsubscribe of this.nativeSubscriptions) unsubscribe();
    this.nativeSubscriptions = [];
    if (this.useNative) nativeRelay.stop();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    if (chatStore.getState().status !== 'idle') {
      chatStore.set({ status: 'idle', upstream: 'unknown', detail: '' });
    }
  }

  /** 切到某个已订阅的房间：只换视图，不动连接。 */
  async switchRoom(room: string): Promise<void> {
    const settings = this.settings;
    if (!settings) return;
    this.settings = { ...settings, room };
    chatStore.set({ activeRoom: room, messages: [], pending: [], detail: '' });
    await this.loadRoom(room);
    // 不在这里 markRead：进房按书签决定读没读（T16.2，与直连同款）
    await this.refreshPending(room);
  }

  /** 加入一个新房：先让中继订阅，再在已有连接上补订阅。 */
  async addRoom(room: string): Promise<void> {
    const settings = this.settings;
    if (!settings) return;
    if (this.rooms.includes(room)) {
      await this.switchRoom(room);
      return;
    }
    try {
      await subscribeRoom(settings, room);
    } catch (error) {
      chatStore.set({ detail: `加入 ${room} 失败：${String(error)}` });
      return;
    }
    this.rooms = [...this.rooms, room];
    this.settings = { ...this.settings, rooms: this.rooms } as Settings;
    chatStore.set({ rooms: this.rooms });
    const since = await getLastSeq(this.source, room);
    this.sendFrame({ op: 'sub', rooms: [room], since: { [room]: since } });
    await this.switchRoom(room);
  }

  async send(body: string): Promise<void> {
    const settings = this.settings;
    const room = settings?.room;
    const trimmed = body.trim();
    if (!settings || !room || !trimmed) return;

    const cmsgId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const item = { cmsgId, room, body: trimmed, createdAt: Date.now() };
    await addOutbox(item);
    await this.refreshPending(room);

    if (!this.sendFrame({ op: 'send', cmsgId, room, body: trimmed })) {
      await this.flushOutbox(room);
    }
  }

  // --- 内部 ---------------------------------------------------------------

  /**
   * 交给原生服务：它自己 auth/sub/心跳/重连，并在需要时直接发通知。
   * 我们只把 since 算好递过去，之后消费它转发的帧。
   */
  private async startNative(settings: Settings): Promise<void> {
    const since: Record<string, number> = {};
    for (const room of this.rooms) since[room] = await getLastSeq(this.source, room);

    this.nativeSubscriptions.push(
      nativeRelay.onFrame((raw) => {
        try {
          void this.handleFrame(JSON.parse(raw) as RelayFrame);
        } catch {
          /* 原生那边已经解析过一遍，这里失败就当坏帧丢掉 */
        }
      }),
    );
    this.nativeSubscriptions.push(
      nativeRelay.onState((state) => {
        chatStore.set({ status: state === 'up' ? 'online' : 'offline' });
      }),
    );

    chatStore.set({ status: 'connecting', detail: '' });
    nativeRelay.start(settings.relayUrl, settings.auth, since, '');
  }

  private async loadRoom(room: string): Promise<void> {
    const cached = await listMessages(room, 200);
    if (cached.length) chatStore.mergeMessages(cached);
    // 首次连上这台上游时，把它已有的历史当作已读，否则会显示 99+ 的假未读。
    if ((await getReadSeq(this.source, room)) === 0) {
      const last = await getLastSeq(this.source, room);
      if (last > 0) await setReadSeq(this.source, room, last);
    }
  }

  /** 用户真正在看这个房间时清掉未读与 @ 标记。 */
  async markRoomRead(room: string): Promise<void> {
    await this.markRead(room);
    chatStore.setMentions(room, 0);
  }

  private async markRead(room: string): Promise<void> {
    const last = await getLastSeq(this.source, room);
    if (last > 0) await setReadSeq(this.source, room, last);
    chatStore.setUnread(room, 0);
  }

  private async refreshUnread(): Promise<void> {
    for (const room of this.rooms) {
      chatStore.setUnread(room, await countUnread(this.source, room));
      await this.refreshMentions(room);
    }
  }

  private async refreshAllMentions(): Promise<void> {
    for (const room of this.rooms) await this.refreshMentions(room);
  }

  /** 未读里有多少条在 @ 我（够用来标角标，不必精确到永远）。 */
  private async refreshMentions(room: string): Promise<void> {
    if (!this.identity) return;
    const since = await getReadSeq(this.source, room);
    const unread = await messagesSince(this.source, room, since, 200);
    const count = unread.filter((message) => !message.self && isMentioned(message.body, this.identity)).length;
    chatStore.setMentions(room, count);
  }

  private open(): void {
    const settings = this.settings;
    if (!settings || this.stopped) return;
    const auth = parseAuth(settings.auth);
    if (!auth || !/^wss?:\/\//.test(settings.relayUrl)) {
      chatStore.set({ status: 'auth_failed', detail: '中继地址或设备凭据格式不对' });
      return;
    }

    chatStore.set({ status: 'connecting', detail: '' });
    let ws: WebSocket;
    try {
      ws = new WebSocket(settings.relayUrl);
    } catch (error) {
      chatStore.set({ status: 'offline', detail: `无法创建连接：${String(error)}` });
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.lastFrameAt = Date.now();

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.sendFrame({ op: 'auth', deviceId: auth.deviceId, token: auth.token });
      this.startHeartbeat(ws);
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.lastFrameAt = Date.now();
      let frame: RelayFrame;
      try {
        frame = JSON.parse(String(event.data)) as RelayFrame;
      } catch {
        return;
      }
      void this.handleFrame(frame);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      chatStore.set({ status: 'offline', upstream: 'unknown' });
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      chatStore.set({ detail: '连接出错，正在重试' });
    };
  }

  private async handleFrame(frame: RelayFrame): Promise<void> {
    const settings = this.settings;
    if (!settings) return;

    switch (frame.op) {
      case 'hello': {
        this.identity = typeof frame.identity === 'string' ? frame.identity : this.identity;
        // 中继协议没有自己的 user.id，identityId 保持空串：v2 Mention 只能靠昵称兜底
        chatStore.set({ status: 'online', identity: this.identity, identityId: '', detail: '' });
        // 身份是 hello 才拿到的，之前的未读/@ 统计跑不了，这里补一次
        void this.refreshAllMentions();
        if (this.useNative) return; // 原生服务已经发过 sub，重复订阅会拿到重复历史
        const since: Record<string, number> = {};
        for (const room of this.rooms) since[room] = await getLastSeq(this.source, room);
        if (this.rooms.length) this.sendFrame({ op: 'sub', rooms: this.rooms, since });
        return;
      }
      case 'history': {
        const room = String(frame.room ?? '');
        const messages = (frame.messages as WireMessage[] | undefined) ?? [];
        if (!room || !messages.length) return;
        const stored: StoredMessage[] = messages.map((message) => ({
          source: this.source,
          room,
          seq: message.seq,
          ts: message.ts,
          sender: message.sender,
          body: message.body,
          self: false,
        }));
        await insertMessages(room, stored);
        await setLastSeq(this.source, room, stored[stored.length - 1].seq);
        // 首次同步这个房间时，补进来的历史不该算未读
        if ((await getReadSeq(this.source, room)) === 0) {
          await setReadSeq(this.source, room, stored[stored.length - 1].seq);
        }
        if (room === this.settings?.room) chatStore.mergeMessages(stored);
        chatStore.setUnread(room, await countUnread(this.source, room));
        await this.refreshMentions(room);
        await this.flushOutbox(room);
        return;
      }
      case 'subscribed': {
        const room = this.settings?.room;
        if (!room) return;
        await this.refreshPending(room);
        await this.flushOutbox(room);
        return;
      }
      case 'ack': {
        const room = this.settings?.room;
        if (typeof frame.cmsgId === 'string' && room) {
          await removeOutbox(frame.cmsgId);
          await this.refreshPending(room);
        }
        return;
      }
      case 'msg':
        await this.handleMessage(frame as unknown as MessagePayload);
        return;
      case 'upstream':
        chatStore.set({ upstream: frame.state === 'up' ? 'up' : 'down' });
        return;
      case 'error': {
        const code = String(frame.code ?? 'error');
        if (code === 'bad_credentials') {
          chatStore.set({ status: 'auth_failed', detail: '设备凭据被中继拒绝' });
          return;
        }
        chatStore.set({ detail: `${code}: ${String(frame.message ?? '')}` });
        return;
      }
      default:
        return;
    }
  }

  private async handleMessage(message: MessagePayload): Promise<void> {
    const settings = this.settings;
    if (!settings) return;

    const stored: StoredMessage = {
      source: this.source,
      room: message.room,
      seq: message.seq,
      ts: message.ts,
      sender: message.sender,
      body: message.body,
      self: !!message.self,
    };
    await insertMessages(message.room, [stored]);
    await setLastSeq(this.source, message.room, message.seq);

    const isOpenRoom = message.room === settings.room;
    const isBeingRead = getViewingRoom() === message.room;
    const mentioned = !message.self && isMentioned(message.body, this.identity);

    if (isOpenRoom) chatStore.mergeMessages([stored]);

    if (isBeingRead && isOpenRoom) {
      await setReadSeq(this.source, message.room, message.seq);
      chatStore.setUnread(message.room, 0);
      chatStore.setMentions(message.room, 0);
    } else {
      chatStore.setUnread(message.room, await countUnread(this.source, message.room));
      if (mentioned) {
        chatStore.setMentions(message.room, (chatStore.getState().mentions[message.room] ?? 0) + 1);
      }
    }

    if (message.cmsgId) {
      await removeOutbox(message.cmsgId);
      await this.refreshPending(settings.room);
    }

    const wanted = settings.notifyMode === 'mention' ? mentioned : true;
    if (!message.self && settings.notifications && wanted) {
      await notifyMessage({
        room: message.room,
        seq: message.seq,
        sender: message.sender,
        body: message.body,
      });
    }
  }

  private async flushOutbox(room: string): Promise<void> {
    const pending = await listOutbox(room);
    for (const item of pending) {
      this.sendFrame({ op: 'send', cmsgId: item.cmsgId, room, body: item.body });
    }
    await this.refreshPending(room);
  }

  private async refreshPending(room: string): Promise<void> {
    chatStore.set({ pending: await listOutbox(room) });
  }

  private sendFrame(frame: unknown): boolean {
    if (this.useNative) return nativeRelay.send(frame);
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private startHeartbeat(ws: WebSocket): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws !== ws) return;
      if (Date.now() - this.lastFrameAt > SILENCE_LIMIT_MS) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        return;
      }
      this.sendFrame({ op: 'ping', t: Date.now() });
    }, HEARTBEAT_MS);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const base = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** this.attempt);
    this.attempt += 1;
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

export const relayClient = new RelayClient();
