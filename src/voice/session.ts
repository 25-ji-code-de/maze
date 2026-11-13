/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * VoiceSession：把 VoiceManager 接到聊天层。
 *
 * 分工：VoiceManager 只管协议状态机（不 import 本项目任何模块），
 * 这里负责三件集成的事——
 *   1. 用当前 session 身份装配 deps（identity/authenticated 决定 join 门槛）
 *   2. 把文字聊天 socket 的 voice:state 快照喂给 applySnapshot
 *   3. 盯着 chatStore 的 identityId：换身份 = 旧 membership 作废，直接 leave
 *      （浏览器版对齐：同身份走 renew，不同身份 leave）
 *   4. 聊天层换证（onSessionUpdated，SEKAI Pass token 轮换的同 socket 重认证）→ renew：
 *      membership 的 authUntil 只跟随 join/renew 时签的 lease（5 分钟），
 *      heartbeat 不续它，没人 renew 就会周期性掉线
 *
 * UI 层（语音面板）拿 attach(room) 返回的 manager 驱动 join/microphone/leave，
 * 用 manager.subscribe() 渲染状态；本类不 import 任何 UI。
 */

import { VoiceManager, type Snapshot } from './manager.ts';
import type { VoiceManagerDeps } from './types.ts';
import { chatStore } from '../store.ts';

/** 对聊天层的最小依赖面，测试用 fake 顶替。 */
export type VoiceBridge = {
  /** https://chat.nightcord.de5.net 这样的 REST base */
  voiceBase(): string;
  /** 语音 REST 要带的 Origin（上游按白名单校验） */
  webOrigin(): string;
  currentProfile(): { id: string; authenticated: boolean } | null;
  requestVoiceTicket(room: string): Promise<string>;
  setVoiceStateHandler(handler: ((snapshot: unknown) => void) | null): void;
  /**
   * 订阅「聊天 session 换证成功」（同一条 socket 上换 token 后服务端回的新 session 帧）。
   * 语音 membership 的 authUntil 跟着 SEKAI Pass lease（5 分钟）走，不换证就到期掉线；
   * 收到通知时 renew（同身份才真的续约，renew 内部自校验）。
   */
  onSessionUpdated(listener: () => void): () => void;
};

/** WebRTC 平台件（adapter.ts 的真身或测试替身）。不在此 import adapter——
 * 那样 session 就拖上了 react-native-webrtc，node 测试里 NativeModules 不存在会直接炸。 */
export type VoicePlatform = Pick<VoiceManagerDeps, 'peerFactory' | 'mediaDevices' | 'playbackFactory' | 'fetchImpl'>;

export class VoiceSession {
  private readonly bridge: VoiceBridge;
  private readonly platform: VoicePlatform;
  private manager: VoiceManager | null = null;
  private deps: VoiceManagerDeps | null = null;
  private room = '';
  private boundBase = '';
  private joinedIdentity: string | null = null;
  private readonly unsubscribeStore: () => void;
  private readonly unsubscribeSession: () => void;
  /** 单飞：两个房间的探测帧会同毫秒带回两个 session 帧，并发 renew 会撞 ticket 1 秒限流 */
  private renewing = false;

  constructor(bridge: VoiceBridge, platform: VoicePlatform) {
    this.bridge = bridge;
    this.platform = platform;
    this.unsubscribeStore = chatStore.subscribe(() => this.onIdentityChange());
    // 聊天层换证（SEKAI Pass token 轮换）→ 续约语音 membership。
    // renew 内部自校验：没加入、或身份和加入时不一致就直接返回，不会误续约。
    this.unsubscribeSession = bridge.onSessionUpdated(() => {
      if (this.renewing || !this.manager) return;
      this.renewing = true;
      void this.manager
        .renew()
        .catch(() => {})
        .finally(() => {
          this.renewing = false;
        });
    });
  }

  /** 当前房间的语音管理器；还没 attach 过返回 null。 */
  get current(): VoiceManager | null {
    return this.manager;
  }

  /**
   * 绑定房间（切房间时重复调用；同房间重复调用是 no-op）。
   * base 变了（典型：attach 发生在 connect 之前、source 还是空串）也会重建，
   * 否则 manager 手里握着空 base，discover 永远 404。
   */
  attach(room: string): VoiceManager {
    const base = this.bridge.voiceBase();
    if (this.manager && this.room === room && this.boundBase === base) return this.manager;
    this.manager?.destroy();
    this.room = room;
    this.boundBase = base;
    const profile = this.bridge.currentProfile();
    this.joinedIdentity = profile?.id ?? null;
    this.deps = {
      base,
      room,
      origin: this.bridge.webOrigin(),
      identity: profile?.id ?? '',
      authenticated: profile?.authenticated === true,
      ticket: () => this.bridge.requestVoiceTicket(room),
      ...this.platform,
    };
    this.bridge.setVoiceStateHandler((snapshot) => {
      this.manager?.applySnapshot(snapshot as Snapshot | undefined);
    });
    this.manager = new VoiceManager(this.deps);
    return this.manager;
  }

  /** 身份变化（登录/登出/换号）时旧 membership 必须作废，否则服务端按旧 user 记账。 */
  private onIdentityChange(): void {
    const id = chatStore.getState().identityId;
    if (!this.manager || !id || id === this.joinedIdentity) return;
    this.joinedIdentity = id;
    if (this.deps) {
      const profile = this.bridge.currentProfile();
      this.deps.identity = profile?.id ?? '';
      this.deps.authenticated = profile?.authenticated === true;
    }
    void this.manager.leave();
  }

  /** 登出/切上游等场景由 UI 层调用；disconnect 时聊天层会自己清 handler。 */
  detach(): void {
    this.bridge.setVoiceStateHandler(null);
    this.manager?.destroy();
    this.manager = null;
    this.deps = null;
    this.room = '';
  }

  destroy(): void {
    this.detach();
    this.unsubscribeStore();
    this.unsubscribeSession();
  }
}
