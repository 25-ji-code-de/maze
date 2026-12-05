/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 直连官方后端（chat.nightcord.de5.net）。协议以 nightcord/backend/src/chat.ts 为准：
 *
 *   - 一房间一条连接，URL = {origin}/api/room/{room}/websocket，没有 sub 概念
 *   - 握手头必须带 origin（服务端按白名单校验，不在里面直接 403），
 *     访客还要带 __Host-nightcord_guest
 *   - 首帧 {name}（访客）或 {accessToken}（SEKAI Pass）
 *   - 服务端先逐条重放最多 100 条历史，再发 {ready}；**入站不分 ready 前后**
 *   - 消息帧 {name, message, timestamp, user}，user 是完整 profile，
 *     所以「哪条是我发的」直接比 user.id，不靠昵称
 *   - 没有 ack、没有 seq：不存在「未确认」这回事，重连时重放会把自己的消息带回来
 *   - 心跳只能走 WebSocket 协议层 ping，应用层发帧会被当成聊天正文
 */

import { MESSAGE_MAX_LENGTH, type Settings, WEB_ORIGIN } from '../config';
import {
  addOutbox,
  appendMessage,
  countUnread,
  getLastSeq,
  getReadSeq,
  listMessages,
  listOutbox,
  messagesSince,
  removeOutbox,
  setReadSeq,
  type StoredMessage,
} from '../db';
import { AppState } from 'react-native';
import { getViewingRoom } from '../notify';
import { isMentioned } from '../sekai/mention.ts';
import { chatStore, type ChatState } from '../store';
import * as nativeRelay from '../../modules/relay-service';
import { type Member, type WireUser, applyPresence, readPresence } from '../sekai/presence';
import { ensureGuestSession } from './guest-session';
import { ReconnectGate, retryAfterFromFrame } from './rate-limit';
import { deliver } from './inbox';
import { uuid, VoiceError } from '../voice/manager.ts';

const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** 上游不给我们发任何应用层心跳，静默这么久就当连接已死。 */
const SILENCE_LIMIT_MS = 75_000;
/** 探测帧发出后等这么久没回音才认定连接死了。 */
const PROBE_TIMEOUT_MS = 15_000;
const WATCHDOG_MS = 25_000;
/**
 * 待发消息交出后这么久还没被自己的回显撤掉，就当作发丢了（写进了将死的 socket），
 * 下次 flush 重发。上游没有 ack，这是唯一的丢帧补偿。
 */
const HANDOFF_TIMEOUT_MS = 75_000;

type Profile = {
  id: string;
  displayName: string;
  username?: string;
  authenticated?: boolean;
  avatarUrl?: string | null;
};

type Link = {
  room: string;
  ws: WebSocket | null;
  ready: boolean;
  gen: number;
  attempt: number;
  lastFrameAt: number;
  /** 静默探测的发出时刻；0 = 没有待决探测。收到任何帧即清零。 */
  probeSentAt: number;
  guestExpiresAt: number;
  watchdog: ReturnType<typeof setInterval> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  /** guest_session_required 只重试一次，第二次就认输 */
  guestRecoveries: number;
  /** auth_invalid / 4001 之后不再重连，等人重新设置 */
  dead: boolean;
};

/** RN 的 WebSocket 支持第三参数传 headers（真机上就是握手的请求头），但 DOM 的类型里没有。 */
const RNWebSocket = WebSocket as unknown as new (
  url: string,
  protocols?: string | string[] | null,
  options?: { headers?: Record<string, string> },
) => WebSocket;

function openSocket(url: string, headers: Record<string, string>): WebSocket {
  return new RNWebSocket(url, null, { headers });
}

export class UpstreamClient {
  private settings: Settings | null = null;
  /** 落库分区用：直连的上游地址自成一套，与中继的记录互不覆盖 */
  private source = '';
  private links = new Map<string, Link>();
  private profile: Profile | null = null;
  private stopped = true;
  /**
   * 本次进程里已经交给 socket 的待发消息（cmsgId → 交出时间），避免重连时重复投递。
   * 交出太久（HANDOFF_TIMEOUT_MS）还没被回显撤掉的视为发丢，允许重发——
   * 否则写进僵尸 socket 的消息会让「等待确认」横幅永久卡住（真机实锤过）。
   */
  private handedOff = new Map<string, number>();
  /** 服务端明确拒收（message_repeated 等）= 从未送达的 cmsgId：重发时跳过查重撤队 */
  private readonly knownUndelivered = new Set<string>();
  /** 每房间最近一次交出的 cmsgId：限流帧回来时定位是哪条被拒 */
  private readonly lastHandoffByRoom = new Map<string, string>();
  /** 冷却倒计时 tick：每秒刷 store 驱动横幅倒数，到点清冷却状态 */
  private cooldownTick: ReturnType<typeof setInterval> | null = null;
  /** 正在 flushOutbox 的房间：同房间并发 flush 会重复投递（见 flushOutbox） */
  private flushing = new Set<string>();
  /** 每个房间的在线成员。服务端不发完整名单，只推增量，所以只能自己攒。 */
  private rosters = new Map<string, Member[]>();
  /** 有原生前台服务时，连接/心跳/重连/通知都在原生层，JS 只消费帧。 */
  private readonly useNative = nativeRelay.isAvailable;
  private nativeSubscriptions: Array<() => void> = [];
  /**
   * voice:ticket 的往返：JS 发 {type:'voice:ticket', requestId}（借文字聊天的
   * socket 当信令通道），服务端在同一条连接上回带 ticket 或 code。
   * 响应帧在 handleFrame 里按 requestId 认领。
   */
  private voiceTickets = new Map<string, {
    room: string;
    resolve: (ticket: string) => void;
    reject: (error: VoiceError) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  /** VoiceSession 挂上来收 voice:state 快照；语音未启用时为 null。 */
  onVoiceState: ((snapshot: unknown) => void) | null = null;

  /**
   * 服务端限流冷却闸（caae885）：重连调度与 outbox 共用。
   * 服务端冷却可达分钟级，远超我们的退避上限——不并进来会被反复关 1013。
   */
  private readonly rateGate = new ReconnectGate();

  setVoiceStateHandler(handler: ((snapshot: unknown) => void) | null): void {
    this.onVoiceState = handler;
  }

  /** VoiceSession 挂上来收「聊天 session 已换证」通知（同一条 socket 上换 token 成功）。 */
  private sessionListeners = new Set<() => void>();

  onSessionUpdated(listener: () => void): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }
  /**
   * 待发队列巡检：ready 不常来（连接一直保持健康时再也不来），
   * 超时发丢的条目靠这个周期扫出来补发。30s × 每条一次 listOutbox，
   * 代价可以忽略。
   */
  private outboxSweep: ReturnType<typeof setInterval> | null = null;

  connect(settings: Settings): void {
    this.disconnect();
    this.settings = settings;
    this.source = settings.upstreamOrigin;
    this.stopped = false;

    chatStore.set({
      rooms: [...settings.rooms],
      activeRoom: settings.room,
      messages: [],
      pending: [],
      unread: {},
      mentions: {},
    });

    void (async () => {
      await this.loadRoom(settings.room);
      await this.refreshUnread();
      if (this.stopped) return;
      this.outboxSweep = setInterval(() => {
        if (this.stopped) return;
        for (const room of this.links.keys()) this.flushOutbox(room);
      }, 30_000);
      if (this.useNative) {
        this.startNative();
        return;
      }
      for (const room of settings.rooms) this.openRoom(room);
    })();
  }

  disconnect(): void {
    this.stopped = true;
    this.rosters.clear();
    // sessionListeners 不清：VoiceSession 构造时注册的换证订阅是会话级的，
    // 而 connect() 第一行就调 disconnect()——清了它 renew 永远接不上（2026-11-13 实锤）
    for (const pending of this.voiceTickets.values()) {
      clearTimeout(pending.timer);
      pending.reject(new VoiceError('chat_unavailable'));
    }
    this.voiceTickets.clear();
    this.onVoiceState = null;
    if (this.outboxSweep) {
      clearInterval(this.outboxSweep);
      this.outboxSweep = null;
    }
    if (this.cooldownTick) {
      clearInterval(this.cooldownTick);
      this.cooldownTick = null;
      chatStore.set({ cooldownUntil: 0 });
    }
    for (const unsubscribe of this.nativeSubscriptions) unsubscribe();
    this.nativeSubscriptions = [];
    if (this.useNative) nativeRelay.stopUpstream();
    for (const link of this.links.values()) this.closeLink(link);
    this.links.clear();
    this.handedOff.clear();
    this.profile = null;
    if (chatStore.getState().status !== 'idle') {
      chatStore.set({ status: 'idle', upstream: 'unknown', detail: '' });
    }
  }

  /** 切房间只换视图：直连是每房间一条连接，别的房间还在收。 */
  async switchRoom(room: string): Promise<void> {
    const settings = this.settings;
    if (!settings) return;
    this.settings = { ...settings, room };
    chatStore.set({
      activeRoom: room,
      messages: [],
      pending: [],
      detail: '',
      members: this.rosters.get(room) ?? [],
    });
    await this.loadRoom(room);
    // 不在这里 markRead：新语义（T16.2）由 ChatScreen 进房时按书签决定——
    // 有书签恢复位置（继续计入未读），没书签落底即读
    await this.refreshPending(room);
  }

  /** 加入房间 = 直接连上去（官方后端按名字自动建房间，不需要先登记）。 */
  async addRoom(room: string): Promise<void> {
    const settings = this.settings;
    if (!settings) return;
    if (this.settings?.rooms.includes(room)) {
      await this.switchRoom(room);
      return;
    }
    this.settings = { ...settings, rooms: [...settings.rooms, room] };
    chatStore.set({ rooms: this.settings.rooms });
    this.openRoom(room);
    await this.switchRoom(room);
  }

  async send(body: string): Promise<void> {
    const settings = this.settings;
    const room = settings?.room;
    const trimmed = body.trim();
    if (!settings || !room || !trimmed) return;
    if (trimmed.length > MESSAGE_MAX_LENGTH) {
      chatStore.set({ detail: `正文超过 ${MESSAGE_MAX_LENGTH} 个字符，上游会拒收` });
      return;
    }

    const cmsgId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await addOutbox({ cmsgId, room, body: trimmed, createdAt: Date.now() });
    await this.refreshPending(room);
    // 冷却期只入队不投递：outbox 是事实来源，闸放行后由 sweep/ready 补发
    if (this.rateGate.blocked) return;

    if (this.useNative) {
      // 离线/未 ready 就只暂存不投递：outbox 是唯一事实来源，等 ready 后由
      // flushOutbox 统一补发。塞进原生队列没有好处——它容量 20、满了会静默丢。
      const link = this.links.get(room);
      if (link?.ready && nativeRelay.sendUpstream(room, trimmed)) {
        this.handedOff.set(cmsgId, Date.now());
        this.lastHandoffByRoom.set(room, cmsgId);
      }
      return;
    }
    this.flushOutbox(room);
  }

  /** 在线名单。原生模式下以原生层为准（JS 在后台会被挂起，会漏帧）。 */
  membersOf(room: string): Member[] {
    return this.rosters.get(room) ?? [];
  }

  /** 用原生层维护的名单覆盖本地（回到前台时补一次，防止后台漏帧导致名单过时）。 */
  adoptRoster(room: string, members: Member[]): void {
    this.rosters.set(room, members);
    if (room === this.settings?.room) chatStore.set({ members });
  }

  /**
   * 用原生名单覆盖所有房间的本地名单。
   *
   * JS 名单是纯增量的（joined 加、quit 减），两处窗口会永久漏掉 quit 留下鬼影：
   * 断线重连期间、App 挂起期间（原生前台服务照收，JS 暂停）。原生层在每次
   * onOpen 时清空重放、名单始终是准的，所以重连完成（state 'up'，此时重放已走完）
   * 和回前台时都以它为准刷一遍——否则顶栏「N 人在线」只增不减（2026-11-13 实锤）。
   */
  private refreshRostersFromNative(): void {
    const settings = this.settings;
    if (!settings) return;
    for (const room of settings.rooms) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(nativeRelay.roomMembers(room));
      } catch {
        continue;
      }
      if (!Array.isArray(parsed)) continue;
      let members: Member[] = [];
      for (const item of parsed) {
        members = applyPresence(members, { kind: 'joined', user: item as WireUser });
      }
      // 空数组也照收：重连后原生名单刚重建，「真的没人」和「还没连上」都以原生为准，
      // 后者会随后续重放的 joined 帧自己长回来。
      this.adoptRoster(room, members);
    }
  }

  async markRoomRead(room: string): Promise<void> {
    await this.markRead(room);
    chatStore.setMentions(room, 0);
  }

  // --- 语音信令 ---------------------------------------------------------------
  // 语音频道的 SDP/媒体走 HTTP + WebRTC（见 src/voice/），只有 ticket 和
  // presence 快照借道文字聊天的 socket：ticket 是发出去等同连接回帧的往返，
  // voice:state 是服务端推的广播，都在 handleFrame 里分派。

  /** 语音 REST 的 base（wss:// upstream → https://）。语音未启用时为空串。 */
  voiceBase(): string {
    return this.source.replace(/^wss:/, 'https:');
  }

  /** 语音 REST 要带的 Origin（上游按白名单校验）。 */
  webOrigin(): string {
    return WEB_ORIGIN;
  }

  /** 当前身份（session 帧攒下的 profile）。语音 join 前用它判登录态和 identity。 */
  currentProfile(): { id: string; authenticated: boolean } | null {
    const profile = this.profile;
    if (!profile?.id) return null;
    return { id: profile.id, authenticated: profile.authenticated === true };
  }

  /**
   * 经文字聊天 socket 申请 voice ticket。
   * reject 的 error.code：chat_unavailable（连接没就绪）、ticket_timeout，
   * 或服务端回的 code（login_required 等）。
   */
  requestVoiceTicket(room: string): Promise<string> {
    const requestId = uuid();
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.voiceTickets.delete(requestId);
        reject(new VoiceError('ticket_timeout'));
      }, 10_000);
      this.voiceTickets.set(requestId, { room, resolve, reject, timer });
      const frame = JSON.stringify({ type: 'voice:ticket', requestId });
      let sent: boolean;
      if (this.useNative) {
        sent = nativeRelay.sendUpstreamControl(room, frame);
      } else {
        const link = this.links.get(room);
        sent = false;
        if (link?.ready && link.ws) {
          try {
            link.ws.send(frame);
            sent = true;
          } catch {
            sent = false;
          }
        }
      }
      if (!sent) {
        clearTimeout(timer);
        this.voiceTickets.delete(requestId);
        reject(new VoiceError('chat_unavailable'));
      }
    });
  }

  // --- 连接 ---------------------------------------------------------------

  /**
   * 交给原生前台服务：它自己拿访客会话、每房间一条连接、reconnect、发通知。
   * 我们只把帧接回来落库，并在前台用同一条身份继续发消息。
   */
  private startNative(): void {
    const settings = this.settings;
    if (!settings) return;

    for (const room of settings.rooms) this.ensureLink(room);

    this.nativeSubscriptions.push(
      nativeRelay.onFrame((raw, room) => {
        if (__DEV__) console.log('[direct] frame', room, raw.slice(0, 160));
        const link = this.links.get(room);
        if (!link) {
          if (__DEV__) console.log('[direct] 未知房间的帧，丢弃', room);
          return;
        }
        link.lastFrameAt = Date.now();
        link.probeSentAt = 0;
        this.handleFrame(link, raw, true);
      }),
    );
    this.nativeSubscriptions.push(
      nativeRelay.onState((state) => {
        chatStore.set({ status: state === 'up' ? 'online' : 'offline' });
        // 'up' 在原生重连、重放完 joined 之后才发：此刻原生名单是准的，刷掉 JS 鬼影
        if (state === 'up') this.refreshRostersFromNative();
      }),
    );
    // 回前台：挂起期间漏掉的 quit 帧补不回来，直接以原生名单为准
    const appStateSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') this.refreshRostersFromNative();
    });
    this.nativeSubscriptions.push(() => appStateSub.remove());

    chatStore.set({ status: 'connecting', detail: '' });
    if (__DEV__) console.log('[direct] 交给原生服务', this.source, settings.rooms, settings.name.trim());
    try {
      nativeRelay.startUpstream(this.source, settings.rooms, settings.name.trim());
    } catch (error) {
      // Android 12+ 不允许从后台起前台服务；等回到前台再连，别把它抛成未捕获异常
      chatStore.set({ status: 'offline', detail: '回到前台后会重新连接' });
      if (__DEV__) console.log('[direct] 原生服务没起来（可能在后台）', String(error));
    }
  }

  /** 只建状态位，不建 socket（原生模式下 socket 在 Kotlin 那边）。 */
  private ensureLink(room: string): Link {
    const existing = this.links.get(room);
    if (existing) return existing;
    const link: Link = {
      room,
      ws: null,
      ready: false,
      gen: 0,
      attempt: 0,
      lastFrameAt: 0,
      probeSentAt: 0,
      guestExpiresAt: 0,
      watchdog: null,
      reconnectTimer: null,
      guestRecoveries: 0,
      dead: false,
    };
    this.links.set(room, link);
    return link;
  }

  private openRoom(room: string): void {
    if (this.stopped || !this.settings) return;
    const link = this.ensureLink(room);
    if (link.ws) return;
    link.gen += 1;
    chatStore.set({ status: 'connecting' });
    void this.openSocket(link, link.gen);
  }

  private async openSocket(link: Link, gen: number): Promise<void> {
    if (this.stopped || !this.settings || link.dead) return;

    let cookie: string;
    let guestExpiresAt: number;
    try {
      const session = await ensureGuestSession(this.source);
      cookie = session.cookie;
      guestExpiresAt = session.expiresAt;
    } catch (error) {
      // 访客会话 429 带 retryAfter：冷却期内重连必然再撞，先记闸再退避
      const retryAfter = (error as { retryAfter?: number }).retryAfter;
      if (typeof retryAfter === 'number') this.rateGate.defer(retryAfter);
      chatStore.set({ status: 'auth_failed', detail: String(error instanceof Error ? error.message : error) });
      this.scheduleReconnect(link, gen);
      return;
    }
    if (this.stopped || link.gen !== gen) return;
    link.guestExpiresAt = guestExpiresAt;

    let ws: WebSocket;
    try {
      ws = openSocket(`${this.source}/api/room/${encodeURIComponent(link.room)}/websocket`, {
        origin: WEB_ORIGIN,
        cookie,
      });
    } catch (error) {
      chatStore.set({ status: 'offline', detail: `无法创建连接：${String(error)}` });
      this.scheduleReconnect(link, gen);
      return;
    }

    link.ws = ws;
    link.lastFrameAt = Date.now();
    link.probeSentAt = 0;

    ws.onopen = () => {
      if (link.gen !== gen || this.stopped) return;
      link.attempt = 0;
      // 新连接 = 服务端马上重放一份全量在线名单（joined 帧，ready 之前到）。
      // 不先清空的话，断开期间离开的成员会永远留在名单里——只增不减。
      this.rosters.set(link.room, []);
      if (link.room === this.settings?.room) chatStore.set({ members: [] });
      const name = this.settings?.name.trim() ?? '';
      try {
        // 访客首帧带昵称；拿到 SEKAI Pass 之后这里换成 { accessToken }。
        // isMobile：上游 fa9295fe 起的设备自报——RN 的 User-Agent 探不出移动端，必须主动带
        ws.send(JSON.stringify(name ? { name, isMobile: true } : { isMobile: true }));
      } catch {
        /* close 回调会接手 */
      }
      this.startWatchdog(link, gen);
    };

    ws.onmessage = (event) => {
      if (link.gen !== gen) return;
      link.lastFrameAt = Date.now();
      link.probeSentAt = 0;
      this.handleFrame(link, String(event.data));
    };

    ws.onclose = () => {
      if (link.gen !== gen) return;
      link.ws = null;
      link.ready = false;
      this.stopWatchdog(link);
      chatStore.set({ status: 'offline' });
      this.scheduleReconnect(link, gen);
    };

    ws.onerror = () => {
      if (link.gen !== gen) return;
      chatStore.set({ detail: '连接出错，正在重试' });
    };
  }

  private closeLink(link: Link): void {
    link.gen += 1;
    this.stopWatchdog(link);
    if (link.reconnectTimer) {
      clearTimeout(link.reconnectTimer);
      link.reconnectTimer = null;
    }
    const ws = link.ws;
    link.ws = null;
    link.ready = false;
    if (ws) {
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
  }

  private scheduleReconnect(link: Link, gen: number): void {
    if (this.stopped || link.dead || link.reconnectTimer) return;
    const base = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** link.attempt);
    link.attempt += 1;
    const jittered = Math.round(base * (0.8 + Math.random() * 0.4));
    // 与上游 websocket-mgr 同款：退避和服务端冷却取大者
    const delay = Math.max(jittered, this.rateGate.remaining());
    link.reconnectTimer = setTimeout(() => {
      link.reconnectTimer = null;
      if (this.stopped || link.gen !== gen) return;
      void this.openSocket(link, gen);
    }, delay);
  }

  private startWatchdog(link: Link, gen: number): void {
    this.stopWatchdog(link);
    link.watchdog = setInterval(() => {
      if (link.gen !== gen || !link.ws) return;
      const silence = Date.now() - link.lastFrameAt;
      if (silence > SILENCE_LIMIT_MS) {
        // 上游在安静房间里不推任何帧，静默 75s 是常态；直接 close 会陷入
        // ~100s 一轮的重连循环（原生侧同款缺陷 2026-11-13 实锤）。
        // 先发探测帧（voice:ticket 会换来回音），超时无回音才认定死了。
        // 服务端限流冷却期内不发——「冷却中发帧」是直接关连接的红线。
        if (link.probeSentAt === 0 && !this.rateGate.blocked) {
          if (__DEV__) console.log('[direct] 静默探测', link.room, silence);
          link.probeSentAt = Date.now();
          try {
            link.ws.send(JSON.stringify({ type: 'voice:ticket', requestId: uuid() }));
          } catch {
            /* close 回调会接手 */
          }
        } else if (Date.now() - link.probeSentAt > PROBE_TIMEOUT_MS) {
          if (__DEV__) console.log('[direct] 探测无回音，重连', link.room);
          try {
            link.ws.close();
          } catch {
            /* ignore */
          }
        }
      }
      if (link.guestExpiresAt && Date.now() >= link.guestExpiresAt) {
        // 访客凭据过期：重开一条（会重新取会话），别在过期身份上继续发
        try {
          link.ws.close();
        } catch {
          /* ignore */
        }
      }
    }, WATCHDOG_MS);
  }

  private stopWatchdog(link: Link): void {
    if (link.watchdog) {
      clearInterval(link.watchdog);
      link.watchdog = null;
    }
  }

  // --- 帧 -----------------------------------------------------------------

  private handleFrame(link: Link, raw: string, nativeMode = false): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    // 语音帧先认领：错误形态 {type:'voice:ticket', requestId, code} 也带 code 字段，
    // 不先拦就会被当成聊天错误帧弹到状态栏
    if (frame.type === 'voice:ticket') {
      const requestId = typeof frame.requestId === 'string' ? frame.requestId : '';
      const pending = requestId ? this.voiceTickets.get(requestId) : undefined;
      if (pending) {
        clearTimeout(pending.timer);
        this.voiceTickets.delete(requestId);
        if (typeof frame.ticket === 'string') pending.resolve(frame.ticket);
        else pending.reject(new VoiceError(typeof frame.code === 'string' ? frame.code : 'voice_unavailable'));
      }
      return;
    }

    if (frame.type === 'voice:state') {
      this.onVoiceState?.(frame.snapshot);
      return;
    }

    // 服务端的错误帧是 {error, code}，先按 code 分派
    if (typeof frame.code === 'string') {
      this.handleCode(link, frame, nativeMode);
      return;
    }

    const user = frame.user as Profile | undefined;

    // 只有会话帧里的 profile 才是「我」：消息帧带的是发送者的 profile，
    // 拿它去覆盖自己的身份会把所有人的消息都判成自己发的（真机踩过）。
    if (frame.type === 'session') {
      if (user?.id) this.setProfile(user);
      link.guestExpiresAt = Number(frame.guestExpiresAt) || link.guestExpiresAt;
      // 换证成功的 session 帧带新的 authExpiresAt；authExpiresAt: 0 的是同名访客多连接的
      // 提示帧，不算换证。语音层要靠这个事件 renew membership（auth lease 只有 5 分钟）。
      if (Number(frame.authExpiresAt) > 0) {
        for (const listener of this.sessionListeners) listener();
      }
      // 同一条 socket 上换 token 之后，服务端回的是新的 session 帧而不是 ready。
      // 这时候要重发之前被 auth_required 打回的那条——先清掉「已交出」记录，
      // 否则它会被当成已投递而永远留在待发队列里。
      //
      // 只在 JS 自己持有 socket 时做：原生模式下重连对 JS 是隐形的（这里看不到 close），
      // link.ready 会一直是 true，清掉 handedOff 就会把早就送达的消息再发一遍，
      // 而重发会拿到新的 timestamp，服务端去重挡不住。
      if (!nativeMode && link.ready) {
        this.handedOff.clear();
        this.flushOutbox(link.room);
      }
      return;
    }

    if (frame.ready) {
      if (user?.id) this.setProfile(user);
      const firstSync = !link.ready;
      link.ready = true;
      link.guestRecoveries = 0;
      chatStore.set({ status: 'online', detail: '' });
      if (firstSync) void this.settleBacklog(link.room);
      this.flushOutbox(link.room);
      return;
    }

    // 在线成员：joined / quit / profile 三种帧，增量维护
    const presence = readPresence(frame);
    if (presence) {
      const next = applyPresence(this.rosters.get(link.room) ?? [], presence);
      this.rosters.set(link.room, next);
      if (link.room === this.settings?.room) chatStore.set({ members: next });
      return;
    }

    if (typeof frame.message === 'string' && typeof frame.timestamp === 'number') {
      void this.handleMessage(link, frame, user);
      return;
    }

    // lease 探测/换证撞上服务端 busy 的瞬态拒绝：我们的探测下一秒就重试成功了，
    // 显示出来只会把正在展示的限流提示顶掉（2026-12-02 真机实锤）——只记日志不进 UI
    if (typeof frame.error === 'string') {
      if (frame.error === 'Please wait for the previous action.') {
        if (__DEV__) console.log('[direct] busy 碰撞，忽略', link.room);
      } else {
        chatStore.set({ detail: frame.error });
      }
    }
  }

  private handleCode(link: Link, frame: Record<string, unknown>, nativeMode = false): void {
    const code = typeof frame.code === 'string' ? frame.code : '';
    const error = typeof frame.error === 'string' ? frame.error : '';
    if (__DEV__) console.log('[direct] 服务端 code', code, error);
    switch (code) {
      case 'guest_session_required': {
        link.ready = false;
        if (link.guestRecoveries >= 1) {
          link.dead = true;
          this.closeLink(link);
          chatStore.set({
            status: 'auth_failed',
            detail: '无法保存访客身份：请检查系统是否限制了应用的网络存储，或改用 SEKAI Pass 登录',
          });
          return;
        }
        link.guestRecoveries += 1;
        if (nativeMode) return;
        void this.reconnectWithFreshSession(link);
        return;
      }
      case 'rate_limited':
      case 'message_repeated': {
        // 冷却秒数进闸：重连调度和 outbox flush 都会让路（caae885）。
        // message_repeated 是重复保护的冷却帧（60s 窗口），同款处理
        const seconds = retryAfterFromFrame(frame);
        if (seconds) this.rateGate.defer(seconds);
        const cooldownText =
          code === 'message_repeated'
            ? seconds
              ? `内容重复，${seconds} 秒后可再发`
              : '内容重复，稍后再试'
            : seconds
              ? `发送太快，${seconds} 秒后自动放行`
              : '发送太快，稍后再试';
        chatStore.set({ detail: cooldownText, cooldownUntil: seconds ? Date.now() + seconds * 1000 : 0 });
        // 冷却倒计时：每秒刷 store 驱动「待发送」横幅的秒数；到点自动撤提示——
        // 不然用户不知道什么时候恢复（2026-12-02 用户反馈）
        if (this.cooldownTick) clearInterval(this.cooldownTick);
        if (seconds) {
          const target = Date.now() + seconds * 1000;
          this.cooldownTick = setInterval(() => {
            if (Date.now() >= target) {
              if (this.cooldownTick) clearInterval(this.cooldownTick);
              this.cooldownTick = null;
              const patch: Partial<ChatState> = { cooldownUntil: 0 };
              if (chatStore.getState().detail === cooldownText) patch.detail = '';
              chatStore.set(patch);
              return;
            }
            chatStore.set({ cooldownUntil: target });
          }, 1000);
        }
        if (code === 'message_repeated') {
          // 服务端明确拒了这条 = 从未送达；给最近交出的那条打标，
          // 重发时跳过「查重撤队」（查重会拿内容相同的已送达前两条误判它已送达）
          const recent = this.lastHandoffByRoom.get(link.room);
          if (recent) this.knownUndelivered.add(recent);
        }
        return;
      }
      case 'guest_unavailable':
        chatStore.set({ detail: '上游暂时拿不到访客身份，正在重试' });
        return;
      case 'auth_required':
        // 访客态不会出现；SEKAI Pass 接入后这里改成刷新 token 重发
        if (!nativeMode) void this.reconnectWithFreshSession(link);
        return;
      case 'auth_invalid':
        link.dead = true;
        this.closeLink(link);
        chatStore.set({ status: 'auth_failed', detail: error || '登录已失效，请重新登录' });
        return;
      case 'auth_unavailable':
        chatStore.set({ detail: '上游认证服务暂时不可用' });
        return;
      default:
        chatStore.set({ detail: error || code });
    }
  }

  private async reconnectWithFreshSession(link: Link): Promise<void> {
    this.closeLink(link);
    const gen = link.gen;
    try {
      await ensureGuestSession(this.source, true);
    } catch (error) {
      chatStore.set({ detail: String(error instanceof Error ? error.message : error) });
    }
    if (this.stopped || link.gen !== gen) return;
    void this.openSocket(link, gen);
  }

  private async handleMessage(link: Link, frame: Record<string, unknown>, user?: Profile): Promise<void> {
    const settings = this.settings;
    if (!settings) return;

    const body = String(frame.message);
    const ts = Number(frame.timestamp);
    // 服务端每条消息都带 profile.id：比昵称可靠，重名也不会认错
    const self = !!user?.id && user.id === this.profile?.id;
    const sender = (user?.displayName || (typeof frame.name === 'string' ? frame.name : '')).trim();

    const seq = await appendMessage(this.source, link.room, { ts, sender, body, self }).catch((error) => {
      if (__DEV__) console.log('[direct] 落库失败', String(error));
      throw error;
    });
    if (__DEV__) console.log('[direct] 落库', link.room, seq, body.slice(0, 24));
    if (seq === null) {
      // 重放：库里已经有了，游标和未读都不该被推动
      if (self) await this.settleOutbox(link.room, body);
      return;
    }

    const stored: StoredMessage = { source: this.source, room: link.room, seq, ts, sender, body, self };
    // ready 之前到的都是服务端重放的历史（最多 100 条），按 backlog 处理：不弹通知
    await deliver(settings, stored, this.profile?.displayName ?? '', { notify: link.ready }, this.profile?.id ?? '');
    if (self) await this.settleOutbox(link.room, body);
  }

  private setProfile(user: Profile): void {
    const changed = this.profile?.id !== user.id || this.profile?.displayName !== user.displayName;
    this.profile = { ...this.profile, ...user };
    if (changed) chatStore.set({ identity: user.displayName, identityId: user.id });
  }

  // --- 待发队列 -----------------------------------------------------------

  /**
   * 把待发消息交给 socket。没有 ack 可等，所以「已交出」只记在内存里：
   * 进程活着时重连不会重复投递；交出超过 HANDOFF_TIMEOUT_MS 还没被回显撤掉的
   * 视为发丢，下次 flush 会重发（进程被杀之后重开属于至少一次投递）。
   *
   * 触发点：ready 帧 + outboxSweep 周期巡检。只有 ready 不够——闪断恢复后
   * 连接可能一直健康、再也不来 ready，超时的条目会永远等不到重发（真机实锤）。
   */
  private flushOutbox(room: string): void {
    const link = this.links.get(room);
    if (!link?.ready) return;
    // 服务端限流冷却期：发了也是送死（冷却中发帧会被关连接），等闸放行
    if (this.rateGate.blocked) return;
    // 防重入：ready 帧触发的 flush 和 30s 巡检可能同一时刻跑，
    // 两个并发流程都读过 listOutbox、都还没记 handedOff 就会重复投递（真机实锤复读）
    if (this.flushing.has(room)) return;
    this.flushing.add(room);
    void (async () => {
      try {
        for (const item of await listOutbox(room)) {
          // 服务端明确拒收过的（message_repeated）= 从未送达：跳过 75s 等待和
          // 查重撤队——查重会拿内容相同的已送达前两条误判它已送达（2026-12-02 实锤）
          const undelivered = this.knownUndelivered.has(item.cmsgId);
          const handedAt = this.handedOff.get(item.cmsgId);
          if (!undelivered && handedAt && Date.now() - handedAt < HANDOFF_TIMEOUT_MS) continue;
          if (handedAt && !undelivered) {
            // 超时重发前先查历史：回显可能只是丢在断线窗口里，其实已送达——
            // 那就只撤队，别真的重发一条一模一样的（公屏复读很社死）
            const recent = await listMessages(room, 200);
            if (recent.some((message) => message.self && message.body === item.body)) {
              this.handedOff.delete(item.cmsgId);
              await removeOutbox(item.cmsgId);
              await this.refreshPending(room);
              continue;
            }
          }
          const sent = this.useNative
            ? nativeRelay.sendUpstream(room, item.body)
            : link.ws !== null && this.sendOverSocket(link, item.body);
          if (!sent) return;
          this.handedOff.set(item.cmsgId, Date.now());
          this.lastHandoffByRoom.set(room, item.cmsgId);
          this.knownUndelivered.delete(item.cmsgId);
        }
      } finally {
        this.flushing.delete(room);
      }
    })();
  }

  private sendOverSocket(link: Link, body: string): boolean {
    const ws = link.ws;
    if (!ws) return false;
    try {
      ws.send(JSON.stringify({ message: body }));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 首次连上这台上游：把重放下来的历史整体算作已读。
   * 判据是「这个 source 的已读游标还是 0」——为 0 说明从没读过，不是「有未读」。
   */
  private async settleBacklog(room: string): Promise<void> {
    const read = await getReadSeq(this.source, room);
    if (read !== 0) return;
    const last = await getLastSeq(this.source, room);
    if (last <= 0) return;
    await setReadSeq(this.source, room, last);
    chatStore.setUnread(room, 0);
    chatStore.setMentions(room, 0);
  }

  /** 看到自己那条回显，就把对应的待发项撤掉。 */
  private async settleOutbox(room: string, body: string): Promise<void> {
    for (const item of await listOutbox(room)) {
      if (item.body !== body) continue;
      this.handedOff.delete(item.cmsgId);
      await removeOutbox(item.cmsgId);
      break;
    }
    await this.refreshPending(room);
  }

  private async refreshPending(room: string): Promise<void> {
    if (room !== this.settings?.room) return;
    chatStore.set({ pending: await listOutbox(room) });
  }

  // --- 本地状态 -----------------------------------------------------------

  private async loadRoom(room: string): Promise<void> {
    const cached = await listMessages(room, 200);
    if (cached.length) chatStore.mergeMessages(cached);
    // 首次连上这台上游时，把它已有的历史当作已读，否则会显示 99+ 的假未读
    if ((await getReadSeq(this.source, room)) === 0) {
      const last = await getLastSeq(this.source, room);
      if (last > 0) await setReadSeq(this.source, room, last);
    }
  }

  private async markRead(room: string): Promise<void> {
    const last = await getLastSeq(this.source, room);
    if (last > 0) await setReadSeq(this.source, room, last);
    chatStore.setUnread(room, 0);
  }

  private async refreshUnread(): Promise<void> {
    for (const room of this.settings?.rooms ?? []) {
      chatStore.setUnread(room, await countUnread(this.source, room));
      await this.refreshMentions(room);
    }
  }

  private async refreshMentions(room: string): Promise<void> {
    const identity = this.profile?.displayName;
    if (!identity) return;
    const since = await getReadSeq(this.source, room);
    const unread = await messagesSince(this.source, room, since, 200);
    const count = unread.filter((message) => !message.self && isMentioned(message.body, identity, this.profile?.id ?? '')).length;
    chatStore.setMentions(room, count);
  }
}

export const upstreamClient = new UpstreamClient();
