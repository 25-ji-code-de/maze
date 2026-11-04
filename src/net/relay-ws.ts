/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { parseAuth, type Settings } from '../config';
import {
  addOutbox,
  getLastSeq,
  insertMessages,
  listOutbox,
  removeOutbox,
  setLastSeq,
  type StoredMessage,
} from '../db';
import { notifyMessage } from '../notify';
import { chatStore } from '../store';
import type { MessagePayload, RelayFrame, WireMessage } from './rest';

const HEARTBEAT_MS = 25_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** 超过这个时长没收到任何帧就主动重连（中继每 25s 回一次 pong）。 */
const SILENCE_LIMIT_MS = 75_000;

export class RelayClient {
  private ws: WebSocket | null = null;
  private settings: Settings | null = null;
  private stopped = true;
  private attempt = 0;
  private lastFrameAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  /** 用新设置连接；会先断开旧连接。 */
  connect(settings: Settings): void {
    this.disconnect();
    this.settings = settings;
    this.stopped = false;
    this.attempt = 0;
    chatStore.set({ room: settings.room, messages: [], pending: [] });
    this.open();
  }

  disconnect(): void {
    this.stopped = true;
    this.clearTimers();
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

  async send(body: string): Promise<void> {
    const settings = this.settings;
    const trimmed = body.trim();
    if (!settings || !trimmed) return;

    const cmsgId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const item = { cmsgId, room: settings.room, body: trimmed, createdAt: Date.now() };
    await addOutbox(item);
    await this.refreshPending(settings.room);

    if (!this.sendFrame({ op: 'send', cmsgId, room: settings.room, body: trimmed })) {
      await this.flushOutbox();
    }
  }

  // --- 内部 ---------------------------------------------------------------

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
    const room = settings.room;

    switch (frame.op) {
      case 'hello': {
        chatStore.set({ status: 'online' });
        const since = await getLastSeq(room);
        this.sendFrame({ op: 'sub', rooms: [room], since: { [room]: since } });
        return;
      }
      case 'history': {
        const messages = (frame.messages as WireMessage[] | undefined) ?? [];
        if (!messages.length) return;
        const stored: StoredMessage[] = messages.map((message) => ({
          room,
          seq: message.seq,
          ts: message.ts,
          sender: message.sender,
          body: message.body,
          self: false,
        }));
        await insertMessages(room, stored);
        chatStore.mergeMessages(stored);
        await setLastSeq(room, stored[stored.length - 1].seq);
        await this.flushOutbox();
        return;
      }
      case 'subscribed':
        await this.refreshPending(room);
        await this.flushOutbox();
        return;
      case 'ack':
        if (typeof frame.cmsgId === 'string') {
          await removeOutbox(frame.cmsgId);
          await this.refreshPending(room);
        }
        return;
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
      room: message.room,
      seq: message.seq,
      ts: message.ts,
      sender: message.sender,
      body: message.body,
      self: !!message.self,
    };
    await insertMessages(message.room, [stored]);
    chatStore.mergeMessages([stored]);
    await setLastSeq(message.room, message.seq);

    if (message.cmsgId) {
      await removeOutbox(message.cmsgId);
      await this.refreshPending(message.room);
    }

    if (!message.self && settings.notifications) {
      await notifyMessage({
        room: message.room,
        seq: message.seq,
        sender: message.sender,
        body: message.body,
      });
    }
  }

  private async flushOutbox(): Promise<void> {
    const settings = this.settings;
    if (!settings) return;
    const pending = await listOutbox(settings.room);
    for (const item of pending) {
      this.sendFrame({ op: 'send', cmsgId: item.cmsgId, room: settings.room, body: item.body });
    }
    await this.refreshPending(settings.room);
  }

  private async refreshPending(room: string): Promise<void> {
    chatStore.set({ pending: await listOutbox(room) });
  }

  private sendFrame(frame: unknown): boolean {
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
        // 静默过久：主动重连，而不是等系统 TCP 超时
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
