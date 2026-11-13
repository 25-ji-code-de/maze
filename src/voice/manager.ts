/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type {
  MediaStreamLike,
  MediaStreamTrack,
  PeerConnectionLike,
  SessionDescription,
  TrackEventLike,
  VoiceManagerDeps,
} from './types.ts';

export class VoiceError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'VoiceError';
    this.code = code;
  }
}

export type VoiceMember = {
  memberId: string;
  user: { id: string; displayName: string; avatarUrl?: string; authenticated: boolean };
  publishing: boolean;
  publicationVersion: string | null;
  microphone: boolean;
};

export type VoiceDevice = { deviceId: string; label: string };

export type VoiceState = {
  available: boolean;
  loginRequired: boolean;
  joined: boolean;
  busy: boolean;
  microphone: boolean;
  message: string;
  members: VoiceMember[];
  devices: VoiceDevice[];
  /** 接收连续失败超过 3 次，等用户点「恢复连接」而不是自动轰炸。 */
  recoveryNeeded: boolean;
};

type Membership = {
  base: string;
  token: string;
  memberId: string;
  authUntil: number;
  expiresAt: number;
};

type PublisherAttempt = {
  membership: Membership;
  operationId: string;
  generation: number;
  sequence: number;
  pc?: PeerConnectionLike;
  ready: boolean;
  started: boolean;
  closed: boolean;
};

/** Hermes 没有 crypto.randomUUID；后端只要求 [a-zA-Z0-9_-]{16,80}。 */
export function uuid(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * 给 SFU 的 answer 补 usedtx=1。纯 SDP 字符串加工，与平台无关。
 * usedtx 是接收偏好：Cloudflare Calls 的 answer 配的是我们的编码器，生效点在远端。
 */
export function opusDtx(description: SessionDescription): SessionDescription {
  const lines = description.sdp.split(/\r?\n/);
  const payloads = new Set(
    lines.flatMap((line) => /^a=rtpmap:(\d+) opus\/48000/i.exec(line)?.slice(1) ?? []),
  );
  const configured = new Set<string>();
  for (let index = 0; index < lines.length; index++) {
    const match = /^a=fmtp:(\d+) (.*)$/.exec(lines[index]);
    if (!match || !payloads.has(match[1])) continue;
    const parameters = match[2]
      .split(';')
      .map((value) => value.trim())
      .filter((value) => value && !/^usedtx\s*=/i.test(value));
    lines[index] = `a=fmtp:${match[1]} ${[...parameters, 'usedtx=1'].join(';')}`;
    configured.add(match[1]);
  }
  for (const payload of payloads) {
    if (configured.has(payload)) continue;
    const index = lines.findIndex((line) => line.startsWith(`a=rtpmap:${payload} `));
    lines.splice(index + 1, 0, `a=fmtp:${payload} usedtx=1`);
  }
  return { type: description.type, sdp: lines.join('\r\n') };
}

/**
 * VoiceRoom 协议客户端，从浏览器版（nightcord/voice-manager.js）移植。
 *
 * 与浏览器的差异（WebAudio/ autoplay /暖发布器不可移植），收敛为「冷启停」：
 * 关麦 = publisher/stop + 拆 PC，开麦 = 重新 publisher/start。服务端模型本来就支持
 * （publication 缺席即未发布），只是少了秒开的暖路径优化。
 *
 * 状态机约定与浏览器版一致：membership/attempt 用对象身份判时代，generation 防串话；
 * 幂等靠 mutationId + operationId，服务端按 (member, requestId) 去重。
 */
export class VoiceManager {
  private deps: VoiceManagerDeps;
  private fetcher: typeof fetch;

  private state: VoiceState = {
    available: false,
    loginRequired: true,
    joined: false,
    busy: false,
    microphone: false,
    message: '',
    members: [],
    devices: [],
    recoveryNeeded: false,
  };

  private listeners = new Set<(state: VoiceState) => void>();

  private membership: Membership | null = null;
  private identity: string | null = null;
  private generation = 0;
  private micGeneration = 0;
  /** handleError 置位；renew/heartbeat 成功后撤掉——否则瞬态错误会把 pill 永久卡在「需要操作」 */
  private stickyError = false;

  private publisher: PeerConnectionLike | null = null;
  private publisherAttempt: PublisherAttempt | null = null;
  private capture: MediaStreamLike | null = null;
  private capturePending = false;

  private receiver: PeerConnectionLike | null = null;
  private receiverSignature: string | null = null;
  private receiverFailures = 0;
  private reconciling = false;
  private reconcilePromise: Promise<void> | null = null;

  private readonly playbacks = new Map<string, { playback: { setVolume(v: number): void; dispose(): void }; mid: string | null }>();
  private readonly volumes = new Map<string, number>();

  private iceConfig: { iceServers: unknown[]; iceExpiresAt: number } | null = null;
  private icePending: { membership: Membership; promise: Promise<{ iceServers: unknown[]; iceExpiresAt: number }> } | null = null;

  private appliedRevision = -1;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private iceTimer: ReturnType<typeof setTimeout> | null = null;
  private receiverTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: VoiceManagerDeps) {
    this.deps = deps;
    this.fetcher = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  }

  // --- 状态 -----------------------------------------------------------------

  getState(): VoiceState {
    return { ...this.state, members: [...this.state.members], devices: [...this.state.devices] };
  }

  /** 自己在服务端语音成员表里的 id；UI 靠它在成员列表里标「（您）」。未加入为 null。 */
  get selfMemberId(): string | null {
    return this.membership?.memberId ?? null;
  }

  subscribe(listener: (state: VoiceState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) listener(snapshot);
  }

  private error(code = 'voice_unavailable'): VoiceError {
    return new VoiceError(code);
  }

  // --- 协议 -----------------------------------------------------------------

  private apiBase(): string {
    return `${this.deps.base}/api/room/${encodeURIComponent(this.deps.room)}/voice`;
  }

  private headers(membership: Membership | null): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.deps.origin) headers.Origin = this.deps.origin;
    if (membership) headers.Authorization = `Bearer ${membership.token}`;
    return headers;
  }

  private async request(
    action: string,
    input: Record<string, unknown> = {},
    membership = this.membership,
    options: { timeoutMs?: number } = {},
  ): Promise<Record<string, unknown>> {
    if (!membership) throw this.error('membership_expired');
    const response = await this.fetcher(`${membership.base}/${action}`, {
      method: 'POST',
      headers: this.headers(membership),
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
    } as RequestInit);
    const value = (await response.json()) as { code?: string } & Record<string, unknown>;
    if (!response.ok) throw this.error(value.code);
    return value;
  }

  /** 探测房间语音是否开放。集成层在进房/登录态变化时调用。 */
  async discover(): Promise<void> {
    try {
      const response = await this.fetcher(`${this.apiBase()}/config`, {
        cache: 'no-store',
        headers: this.headers(null),
        signal: AbortSignal.timeout(8000),
      } as RequestInit);
      const value = (await response.json()) as { enabled?: boolean; loginRequired?: boolean };
      this.state.available = response.ok && value.enabled === true && !!this.deps.mediaDevices;
      this.state.loginRequired = value.loginRequired !== false;
      if (__DEV__) console.log('[voice] discover', this.deps.room, response.status, JSON.stringify(value), 'available =', this.state.available);
    } catch (error) {
      if (__DEV__) console.log('[voice] discover 失败', this.deps.room, String(error));
      this.state.available = false;
    }
    this.emit();
  }

  private async ticket(): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => reject(this.error('ticket_timeout')), 10000);
        this.deps.ticket().then(resolve, reject);
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async join(): Promise<void> {
    if (this.state.busy || this.membership) return;
    if (__DEV__) console.log('[voice] join 开始', this.deps.room);
    if (this.state.loginRequired && !this.deps.authenticated) {
      this.state.message = '请先使用 SEKAI Pass 登录，再加入语音。';
      this.emit();
      return;
    }
    const generation = ++this.generation;
    const credential = {
      base: this.apiBase(),
      token: Array.from({ length: 32 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join(''),
    };
    this.identity = this.deps.identity;
    this.state.busy = true;
    this.state.message = '正在加入语音会话……';
    this.emit();
    try {
      const ticket = await this.ticket();
      if (generation !== this.generation) return;
      const input = { ticket, clientId: uuid(), joinRequestId: uuid() };
      let result: Record<string, unknown>;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          result = await this.request('join', input, credential as Membership);
          break;
        } catch (error) {
          if (attempt > 0 || (error instanceof VoiceError && error.code)) throw error;
        }
      }
      // result 必然已赋值：循环要么 break 要么抛
      const joined = result! as { memberId: string; authUntil: number; expiresAt: number; snapshot?: Snapshot };
      if (generation !== this.generation) {
        void this.request('leave', {}, { ...credential, ...joined } as Membership).catch(() => {});
        return;
      }
      this.membership = { ...credential, ...joined };
      this.state.joined = true;
      this.state.message = '已加入 · 麦克风已关闭';
      if (__DEV__) console.log('[voice] join 成功', this.deps.room, 'memberId', joined.memberId);
      this.appliedRevision = -1;
      this.receiverSignature = '';
      this.receiverFailures = 0;
      this.applySnapshot(joined.snapshot);
      this.heartbeatTimer = setInterval(() => {
        void this.heartbeat();
      }, 20000);
    } catch (error) {
      void this.request('leave', {}, { ...credential } as Membership).catch(() => {});
      if (generation === this.generation) this.handleError(error);
    } finally {
      if (generation === this.generation) {
        this.state.busy = false;
        this.emit();
      }
    }
  }

  /** 登录态刷新后由集成层调用：在旧 membership 上续约，不用退语音。 */
  async renew(): Promise<void> {
    const membership = this.membership;
    if (!membership || this.identity !== this.deps.identity) return;
    if (__DEV__) console.log('[voice] renew 开始', this.deps.room);
    try {
      const ticket = await this.ticket();
      if (this.membership !== membership) return;
      const value = (await this.request('renew', { ticket }, membership)) as {
        authUntil: number;
        expiresAt: number;
        snapshot?: Snapshot;
      };
      if (this.membership === membership) {
        Object.assign(membership, { authUntil: value.authUntil, expiresAt: value.expiresAt });
        if (__DEV__) console.log('[voice] renew 成功', this.deps.room, 'authUntil', value.authUntil);
        this.restoreNormalMessage();
        this.applySnapshot(value.snapshot);
      }
    } catch (error) {
      if (__DEV__) console.log('[voice] renew 失败', this.deps.room, String(error));
      // rate_limited（并发续约撞 ticket 限流）和 chat_unavailable（换 socket 窗口）
      // 都是瞬态：心跳和下一轮 session 帧会自愈，报 handleError 只会把 pill 打成「需要操作」
      if (error instanceof VoiceError && ['rate_limited', 'chat_unavailable'].includes(error.code)) return;
      if (this.membership === membership) this.handleError(error);
    }
  }

  private async heartbeat(): Promise<void> {
    const membership = this.membership;
    if (!membership) return;
    try {
      const value = (await this.request('heartbeat', {}, membership)) as {
        authUntil: number;
        expiresAt: number;
        snapshot?: Snapshot;
      };
      if (this.membership !== membership) return;
      Object.assign(membership, { authUntil: value.authUntil, expiresAt: value.expiresAt });
      if (__DEV__) console.log('[voice] heartbeat ok', this.deps.room, 'expiresAt', value.expiresAt);
      this.restoreNormalMessage();
      this.applySnapshot(value.snapshot);
    } catch (error) {
      if (__DEV__) console.log('[voice] heartbeat 失败', this.deps.room, String(error));
      if (this.membership !== membership) return;
      if (
        error instanceof VoiceError &&
        ['membership_expired', 'voice_disabled', 'invalid_token', 'login_required'].includes(error.code)
      ) {
        await this.leave();
        this.handleError(error);
      } else if (Date.now() >= Math.min(membership.authUntil, membership.expiresAt)) {
        await this.leave();
      } else {
        this.state.message = '网络暂时中断，正在恢复语音连接…';
        this.stickyError = true;
        this.emit();
      }
    }
  }

  /** 文字聊天帧里的 voice:state snapshot 由集成层喂进来。 */
  applySnapshot(snapshot: Snapshot | undefined): void {
    if (
      !this.membership ||
      !snapshot ||
      !Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision < this.appliedRevision ||
      !Array.isArray(snapshot.members)
    ) {
      return;
    }
    this.appliedRevision = snapshot.revision;
    this.state.members = snapshot.members as VoiceMember[];
    if (!snapshot.members.some((member) => member.memberId === this.membership!.memberId)) {
      // 服务端把自己移除了（过期/配额退役/被顶号）——本地跟着退
      if (__DEV__) console.log('[voice] 快照里没有自己，自动 leave', this.deps.room, 'rev', snapshot.revision);
      void this.leave();
      return;
    }
    this.emit();
    void this.reconcile();
  }

  // --- ICE ------------------------------------------------------------------

  private async ice(membership: Membership): Promise<{ iceServers: unknown[]; iceExpiresAt: number }> {
    if (this.iceConfig && this.iceConfig.iceExpiresAt > Date.now() + 600000) return this.iceConfig;
    if (this.icePending?.membership === membership) return this.icePending.promise;
    const pending = { membership, promise: this.fetchIce(membership) };
    this.icePending = pending;
    try {
      return await pending.promise;
    } finally {
      if (this.icePending === pending) this.icePending = null;
    }
  }

  private async fetchIce(membership: Membership): Promise<{ iceServers: unknown[]; iceExpiresAt: number }> {
    const value = (await this.request('ice', {}, membership)) as { iceServers?: unknown[] };
    if (!Array.isArray(value.iceServers)) throw this.error('voice_unavailable');
    const config = { iceServers: value.iceServers, iceExpiresAt: Date.now() + 3600000 };
    if (this.membership === membership) {
      this.iceConfig = config;
      this.publisher?.setConfiguration({ iceServers: config.iceServers });
      this.receiver?.setConfiguration({ iceServers: config.iceServers });
      if (this.iceTimer) clearTimeout(this.iceTimer);
      this.iceTimer = setTimeout(() => {
        if (this.membership === membership) {
          void this.ice(membership).catch((error: unknown) => {
            if (this.membership === membership && error instanceof VoiceError) this.handleError(error);
          });
        }
      }, 3000000);
    }
    return config;
  }

  // --- PeerConnection 辅助 ----------------------------------------------------

  /** 非 trickle：等 gathering 完成（或超时但已有候选）再发 SDP。 */
  private async gather(pc: PeerConnectionLike, timeoutMs = 8000): Promise<void> {
    if (pc.iceGatheringState === 'complete') return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        done(/^a=candidate:/m.test(pc.localDescription?.sdp || '') ? undefined : this.error('ice_timeout'));
      }, timeoutMs);
      const check = () => {
        if (pc.iceGatheringState === 'complete') done();
        else if (pc.signalingState === 'closed') done(this.error('connection_closed'));
      };
      const done = (error?: VoiceError) => {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', check);
        pc.removeEventListener('signalingstatechange', check);
        error ? reject(error) : resolve();
      };
      pc.addEventListener('icegatheringstatechange', check);
      pc.addEventListener('signalingstatechange', check);
      check();
    });
  }

  private async connected(pc: PeerConnectionLike): Promise<void> {
    if (pc.connectionState === 'connected') return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => done(this.error('connection_timeout')), 10000);
      const check = () => {
        if (pc.connectionState === 'connected') done();
        else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') done(this.error('connection_failed'));
      };
      const done = (error?: VoiceError) => {
        clearTimeout(timer);
        pc.removeEventListener('connectionstatechange', check);
        error ? reject(error) : resolve();
      };
      pc.addEventListener('connectionstatechange', check);
      check();
    });
  }

  // --- 接收（订阅） ------------------------------------------------------------

  private desired(): VoiceMember[] {
    return this.state.members.filter(
      (member) => member.memberId !== this.membership?.memberId && member.publishing,
    );
  }

  /** 等进行中的 reconcile 收尾。测试和集成层用。 */
  async sync(): Promise<void> {
    while (this.reconcilePromise) await this.reconcilePromise;
  }

  reconcile(): Promise<void> {
    if (this.reconciling || !this.membership) return Promise.resolve();
    this.reconciling = true;
    const membership = this.membership;
    const run = (async () => {
      try {
        while (this.membership === membership) {
          const peers = this.desired();
          const signature = peers
            .map((peer) => `${peer.memberId}:${peer.publicationVersion}`)
            .sort()
            .join(',');
          if (signature === this.receiverSignature) break;
          this.closeReceiver();
          const ice = await this.ice(membership);
          if (this.membership !== membership) break;
          const result = (await this.request(
            'subscriptions',
            { memberIds: peers.map((peer) => peer.memberId), mutationId: uuid() },
            membership,
          )) as
            | { empty: true }
            | {
                empty?: false;
                operationId: string;
                generation: number;
                sessionDescription: SessionDescription;
                tracks: { mid: string; memberId: string }[];
              };
          if (this.membership !== membership) break;
          if (!result.empty) {
            const pc = this.deps.peerFactory({ iceServers: ice.iceServers });
            this.receiver = pc;
            const mapping = new Map(result.tracks.map((track) => [track.mid, track.memberId]));
            pc.addEventListener('track', ((event: TrackEventLike) => {
              if (this.receiver !== pc || this.membership !== membership) return;
              const memberId = event.transceiver.mid ? mapping.get(event.transceiver.mid) : undefined;
              if (!memberId) return;
              const previous = this.playbacks.get(memberId);
              previous?.playback.dispose();
              const playback = this.deps.playbackFactory?.(event.track, memberId) ?? {
                setVolume: (volume: number) => event.track.setVolume?.(volume),
                dispose: () => {},
              };
              if (this.volumes.has(memberId)) playback.setVolume(this.volumes.get(memberId)!);
              this.playbacks.set(memberId, { playback, mid: event.transceiver.mid });
            }) as (event: never) => void);
            await pc.setRemoteDescription(result.sessionDescription);
            await pc.setLocalDescription(await pc.createAnswer());
            await this.gather(pc);
            if (this.receiver !== pc || this.membership !== membership) break;
            await this.request(
              'renegotiate',
              { operationId: result.operationId, generation: result.generation, sessionDescription: pc.localDescription, mutationId: uuid() },
              membership,
            );
            await this.connected(pc);
            pc.addEventListener('connectionstatechange', () => {
              if (this.receiver !== pc || this.membership !== membership) return;
              if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') this.retryReceiver();
            });
          }
          this.receiverSignature = signature;
          this.receiverFailures = 0;
          this.state.recoveryNeeded = false;
          this.emit();
        }
      } catch (error) {
        if (this.membership === membership) {
          this.handleError(error);
          this.retryReceiver();
        }
      } finally {
        this.reconciling = false;
        if (this.membership && this.membership !== membership) void this.reconcile();
      }
    })();
    this.reconcilePromise = run;
    void run.finally(() => {
      if (this.reconcilePromise === run) this.reconcilePromise = null;
    });
    return run;
  }

  private retryReceiver(): void {
    if (this.receiverTimer) clearTimeout(this.receiverTimer);
    if (!this.membership) return;
    this.receiverSignature = null;
    this.receiverFailures += 1;
    if (this.receiverFailures > 3) {
      this.state.message = '语音接收中断，请点击恢复连接。';
      this.state.recoveryNeeded = true;
      this.emit();
      return;
    }
    this.receiverTimer = setTimeout(() => {
      void this.reconcile();
    }, 1000 * 2 ** (this.receiverFailures - 1) + Math.random() * 300);
  }

  /** 用户点「恢复连接」。 */
  recover(): void {
    this.receiverFailures = 0;
    this.state.recoveryNeeded = false;
    this.receiverSignature = null;
    void this.reconcile();
    this.emit();
  }

  private closeReceiver(): void {
    this.receiver?.close();
    this.receiver = null;
    for (const { playback } of this.playbacks.values()) playback.dispose();
    this.playbacks.clear();
  }

  setVolume(memberId: string, volume: number): void {
    const value = Math.max(0, Math.min(1, volume));
    this.volumes.set(memberId, value);
    this.playbacks.get(memberId)?.playback.setVolume(value);
  }

  // --- 麦克风（冷启停） ---------------------------------------------------------

  /** 开麦/关麦切换。关麦 = publisher/stop + 拆 PC；再开 = 重新 publisher/start。 */
  async microphone(): Promise<void> {
    if (this.state.microphone || this.capturePending) {
      this.mute();
      return;
    }
    const membership = this.membership;
    if (!membership) return;
    const generation = ++this.micGeneration;
    this.releasePublisher();
    const attempt: PublisherAttempt = {
      membership,
      operationId: uuid(),
      generation: 0,
      sequence: 0,
      ready: false,
      started: false,
      closed: false,
    };
    this.publisherAttempt = attempt;
    this.capturePending = true;
    this.state.message = '正在启用麦克风……';
    this.emit();
    let stream: MediaStreamLike | null = null;
    try {
      const mediaDevices = this.deps.mediaDevices;
      if (!mediaDevices) throw this.error('voice_unavailable');
      // 权限请求留在用户点击里，别拖到网络 await 后面
      stream = await mediaDevices.getUserMedia({ audio: true });
      if (generation !== this.micGeneration || this.membership !== membership) {
        stream.getAudioTracks().forEach((track) => track.stop());
        return;
      }
      this.capture = stream;
      const track = stream.getAudioTracks()[0];
      track.addEventListener('ended', () => {
        if (this.capture === stream) {
          this.mute();
          this.state.message = '麦克风已断开，请检查设备后重新开启。';
          this.emit();
        }
      });
      const ice = await this.ice(membership);
      if (generation !== this.micGeneration || this.membership !== membership) return;
      const pc = this.deps.peerFactory({ iceServers: ice.iceServers });
      this.publisher = pc;
      attempt.pc = pc;
      const transceiver = pc.addTransceiver(track, { direction: 'sendonly' });
      const parameters = transceiver.sender.getParameters();
      if (parameters.encodings?.length) {
        parameters.encodings[0].maxBitrate = 40000;
        await transceiver.sender.setParameters(parameters).catch(() => {});
      }
      await pc.setLocalDescription(await pc.createOffer());
      await this.gather(pc);
      if (generation !== this.micGeneration || this.membership !== membership) return;
      attempt.started = true;
      const result = (await this.request(
        'publisher/start',
        { sessionDescription: pc.localDescription, mid: transceiver.mid, mutationId: attempt.operationId },
        membership,
      )) as { operationId: string; generation: number; sessionDescription: SessionDescription };
      if (generation !== this.micGeneration || this.membership !== membership) {
        void this.stopPublisher(attempt);
        return;
      }
      await pc.setRemoteDescription(opusDtx(result.sessionDescription));
      await this.connected(pc);
      await this.request(
        'publisher/ready',
        { operationId: result.operationId, generation: result.generation, mutationId: uuid() },
        membership,
      );
      if (generation !== this.micGeneration || this.membership !== membership) {
        void this.stopPublisher(attempt);
        return;
      }
      attempt.ready = true;
      attempt.generation = result.generation;
      pc.addEventListener('connectionstatechange', () => {
        if (this.publisher === pc && (pc.connectionState === 'failed' || pc.connectionState === 'disconnected')) {
          this.mute();
          this.state.message = '麦克风连接中断，请重新开启。';
          this.emit();
        }
      });
      this.state.microphone = true;
      this.state.message = '麦克风已开启';
      this.emit();
      const devices = (await mediaDevices.enumerateDevices?.()) ?? [];
      if (generation === this.micGeneration && this.membership === membership) {
        this.state.devices = devices
          .filter((device) => device.kind === 'audioinput')
          .map((device) => ({ deviceId: device.deviceId, label: device.label }));
      }
    } catch (error) {
      if (generation === this.micGeneration && this.membership === membership) {
        this.mute();
        this.handleError(error);
      }
    } finally {
      if (generation !== this.micGeneration || this.membership !== membership || this.publisherAttempt !== attempt) {
        stream?.getAudioTracks().forEach((track) => track.stop());
        if (this.capture === stream) this.capture = null;
      }
      if (generation === this.micGeneration) this.capturePending = false;
      this.emit();
    }
  }

  /** 关麦。停采、停发布（通知服务端撤轨），PC 拆掉。 */
  mute(): void {
    this.micGeneration += 1;
    this.capturePending = false;
    // 先清引用再 stop：track 的 ended 回调会回查 this.capture 并调 mute()，
    // 引用清掉后它自然短路（同步派发的事件源——如测试替身——否则会无限递归）
    const capture = this.capture;
    this.capture = null;
    capture?.getAudioTracks().forEach((track) => {
      track.enabled = false;
      track.stop();
    });
    this.state.microphone = false;
    this.state.message = '已加入 · 麦克风已关闭';
    this.emit();
    this.releasePublisher();
  }

  private releasePublisher(attempt = this.publisherAttempt, notify = true): void {
    if (!attempt || attempt.closed) return;
    attempt.closed = true;
    if (this.publisherAttempt === attempt) {
      this.publisherAttempt = null;
      this.publisher = null;
    }
    attempt.pc?.close();
    if (notify && attempt.started) void this.stopPublisher(attempt);
  }

  private async stopPublisher(attempt: Pick<PublisherAttempt, 'membership' | 'operationId'>): Promise<void> {
    const mutationId = uuid();
    for (let retry = 0; retry < 3; retry++) {
      try {
        await this.request('publisher/stop', { mutationId, operationId: attempt.operationId }, attempt.membership);
        return;
      } catch {
        if (retry < 2) await new Promise((resolve) => setTimeout(resolve, 600 * (retry + 1)));
      }
    }
  }

  // --- 离开 -----------------------------------------------------------------

  async leave(): Promise<void> {
    const membership = this.membership;
    this.membership = null;
    this.generation += 1;
    this.micGeneration += 1;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.iceTimer) clearTimeout(this.iceTimer);
    if (this.receiverTimer) clearTimeout(this.receiverTimer);
    this.heartbeatTimer = null;
    this.iceTimer = null;
    this.receiverTimer = null;
    const capture = this.capture;
    this.capture = null;
    capture?.getAudioTracks().forEach((track) => track.stop());
    this.releasePublisher(this.publisherAttempt, false);
    this.publisher = null;
    this.capturePending = false;
    this.publisherAttempt = null;
    this.closeReceiver();
    this.iceConfig = null;
    this.volumes.clear();
    this.stickyError = false;
    this.state = {
      ...this.state,
      joined: false,
      busy: false,
      microphone: false,
      message: '',
      members: [],
      devices: [],
      recoveryNeeded: false,
    };
    this.emit();
    if (membership) {
      try {
        // RN 的 fetch 没有 keepalive：后台被挂起就丢，服务端 90s 过期 + alarm 会兜底
        await this.request('leave', {}, membership);
      } catch {
        /* 服务端过期和 alarm 负责善后被丢下的 leave */
      }
    }
  }

  private handleError(error: unknown): void {
    const code = error instanceof VoiceError ? error.code : error instanceof Error ? error.name : '';
    if (__DEV__) console.log('[voice] handleError', this.deps.room, code, String(error));
    const messages: Record<string, string> = {
      login_required: '请先使用 SEKAI Pass 登录。',
      voice_disabled: '此房间的语音尚未开放。',
      room_full: '语音房已满，最多 8 人。',
      voice_in_use: '你的账号已在此房间的另一窗口加入语音，请先退出。',
      membership_expired: '语音身份已过期，请重新加入。',
      rate_limited: '操作太快，请稍后再试。',
      chat_unavailable: '请等待文字聊天连接恢复后重试。',
      NotAllowedError: '未获得麦克风权限，你仍可以收听。',
      NotFoundError: '未找到麦克风，你仍可以收听。',
      NotReadableError: '麦克风被占用或暂时不可用，请检查设备。',
      cleanup_pending: '正在关闭旧连接，请稍后恢复连接。',
    };
    this.state.message = messages[code] || '语音连接未完成，请检查网络后重试。';
    // 只有瞬态错误允许被后续的 renew/heartbeat 成功撤掉；登录/房间/麦克风类错误要一直挂着等人处理
    this.stickyError = code === 'rate_limited' || code === 'chat_unavailable';
    this.emit();
  }

  /** 瞬态错误撤掉：renew/heartbeat 成功说明链路健康，旧错误不该把 pill 永久卡在「需要操作」。 */
  private restoreNormalMessage(): void {
    if (!this.stickyError || !this.state.joined) return;
    this.stickyError = false;
    this.state.message = this.state.microphone ? '麦克风已开启' : '已加入 · 麦克风已关闭';
    this.emit();
  }

  destroy(): void {
    void this.leave();
    this.listeners.clear();
  }
}

export type Snapshot = {
  revision: number;
  members: VoiceMember[];
};
