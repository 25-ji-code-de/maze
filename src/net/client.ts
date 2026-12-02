/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 两种连法的统一入口。界面只认这一层，不关心底下是直连官方后端还是自建中继。
 *
 *   direct —— 手机直接连 chat.nightcord.de5.net（upstream-ws.ts）
 *   relay  —— 连 Shadow 中继，由中继代表一个账号去连上游（relay-ws.ts）
 *
 * 两者的本地库都是同一张表，靠 messages.source 分区：换连法不会覆盖旧记录。
 */

import { AppState } from 'react-native';
import type { Settings } from '../config';
import * as nativeRelay from '../../modules/relay-service';
import { type WireUser, applyPresence } from '../sekai/presence';
import { VoiceSession } from '../voice/session';
import { createPeerFactory, mediaDevices, playbackFactory } from '../voice/adapter';
import { relayClient } from './relay-ws';
import { upstreamClient } from './upstream-ws';
import { setGatewaySender } from './upload';
import { expoGatewayUpload } from './upload-gateway';

// 上传的网关通道：原生 multipart（长度正确），node 测试不经过这里
setGatewaySender(expoGatewayUpload);

export type ChatClient = {
  connect(settings: Settings): void;
  disconnect(): void;
  switchRoom(room: string): Promise<void>;
  addRoom(room: string): Promise<void>;
  send(body: string): Promise<void>;
  markRoomRead(room: string): Promise<void>;
};

class ClientRouter implements ChatClient {
  private active: ChatClient | null = null;
  private settings: Settings | null = null;

  connect(settings: Settings): void {
    this.settings = settings;
    const next: ChatClient = settings.mode === 'relay' ? relayClient : upstreamClient;
    if (this.active && this.active !== next) this.active.disconnect();
    this.active = next;
    next.connect(settings);
  }

  disconnect(): void {
    this.active?.disconnect();
    this.active = null;
  }

  switchRoom(room: string): Promise<void> {
    return this.active ? this.active.switchRoom(room) : Promise.resolve();
  }

  addRoom(room: string): Promise<void> {
    return this.active ? this.active.addRoom(room) : Promise.resolve();
  }

  send(body: string): Promise<void> {
    return this.active ? this.active.send(body) : Promise.resolve();
  }

  markRoomRead(room: string): Promise<void> {
    return this.active ? this.active.markRoomRead(room) : Promise.resolve();
  }

  /**
   * 用原生层维护的名单校正当前房间。
   *
   * 服务端只在连接建立时逐个推 joined，之后只有增量帧；App 挂起期间 JS 收不到，
   * 名单就会过时。原生服务一直活着、一直收帧，所以打开名单前先问它一次。
   * 中继模式没有 presence（见 docs/QUIRKS.md Q5），直接跳过。
   */
  refreshMembers(room: string): void {
    if (this.settings?.mode !== 'direct' || !nativeRelay.isAvailable) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(nativeRelay.roomMembers(room));
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return;

    let members = [] as ReturnType<typeof applyPresence>;
    for (const item of parsed) {
      members = applyPresence(members, { kind: 'joined', user: item as WireUser });
    }
    upstreamClient.adoptRoster(room, members);
  }
}

export const chatClient = new ClientRouter();

/**
 * 语音频道（仅 direct 模式可用；relay/Shadow 没有 VoiceRoom API）。
 * UI 层用 voiceSession.attach(room) 拿管理器驱动 join/microphone/leave。
 * bridge = upstreamClient：ticket 借文字聊天 socket，voice:state 快照也走它。
 */
export const voiceSession = new VoiceSession(upstreamClient, {
  peerFactory: createPeerFactory(),
  mediaDevices,
  playbackFactory,
});

/**
 * 需要重连，但**不一定现在**。
 *
 * Android 12+ 禁止从后台启动前台服务（startForegroundService 会抛
 * ForegroundServiceStartNotAllowedException）。典型场景：SEKAI Pass 登录是在浏览器里完成的，
 * 结果回来时 App 还在后台，这时候直接 connect 必被拒——所以先记下来，
 * 等回到前台再连。
 */
let pendingReconnect: Settings | null = null;

export function requestReconnect(settings: Settings): void {
  if (AppState.currentState === 'active') {
    pendingReconnect = null;
    chatClient.connect(settings);
    return;
  }
  pendingReconnect = settings;
}

/** App 回到前台时调用；没有待办就什么都不做。 */
export function flushPendingReconnect(): void {
  if (!pendingReconnect) return;
  const settings = pendingReconnect;
  pendingReconnect = null;
  chatClient.connect(settings);
}
