/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opusDtx, uuid, VoiceError, VoiceManager } from '../src/voice/manager.ts';
import type {
  MediaStreamLike,
  MediaStreamTrack,
  PeerConnectionLike,
  PeerEventType,
  SessionDescription,
  TransceiverLike,
} from '../src/voice/types.ts';

// RN 会预定义 __DEV__；node 测试里没有，语音管理器的诊断日志要判它
(globalThis as { __DEV__?: boolean }).__DEV__ = false;

// --- 测试替身 ---------------------------------------------------------------

type RecordedCall = { action: string; body: Record<string, unknown>; auth: string | null };

type FetchHandler = (action: string, body: Record<string, unknown>) => Record<string, unknown> | { __error: number; code?: string };

function mockFetch(handler: (url: string, init: RequestInit) => { status: number; value: unknown }) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ url, body });
    const { status, value } = handler(url, init ?? {});
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

class FakeTrack implements MediaStreamTrack {
  enabled = true;
  readyState: 'live' | 'ended' = 'live';
  volume = 1;
  private endedListeners = new Set<() => void>();

  stop(): void {
    this.readyState = 'ended';
    for (const listener of this.endedListeners) listener();
  }

  setVolume(volume: number): void {
    this.volume = volume;
  }

  addEventListener(type: 'ended', listener: () => void): void {
    if (type === 'ended') this.endedListeners.add(listener);
  }

  removeEventListener?(type: 'ended', listener: () => void): void {
    if (type === 'ended') this.endedListeners.delete(listener);
  }
}

class FakeStream implements MediaStreamLike {
  readonly track: FakeTrack;

  constructor(track: FakeTrack) {
    this.track = track;
  }

  getAudioTracks(): MediaStreamTrack[] {
    return [this.track];
  }
}

class FakePeer implements PeerConnectionLike {
  connectionState: PeerConnectionLike['connectionState'] = 'new';
  iceGatheringState: PeerConnectionLike['iceGatheringState'] = 'complete';
  signalingState = 'stable';
  localDescription: SessionDescription | null = null;
  remoteDescription: SessionDescription | null = null;
  transceivers: TransceiverLike[] = [];
  closed = false;
  configuration: { iceServers?: unknown[] } | null = null;
  private listeners = new Map<PeerEventType, Set<(event: never) => void>>();

  async setConfiguration(config: { iceServers?: unknown[] }): Promise<void> {
    this.configuration = config;
  }

  async setRemoteDescription(description: SessionDescription): Promise<void> {
    this.remoteDescription = description;
    // 测试替身没有真 ICE：远端描述一落，连接视为就绪
    this.connectionState = 'connected';
  }

  async setLocalDescription(description?: SessionDescription): Promise<void> {
    if (description) this.localDescription = description;
    else if (!this.localDescription) this.localDescription = { type: 'offer', sdp: 'v=0 fake-local' };
  }

  async createOffer(): Promise<SessionDescription> {
    return { type: 'offer', sdp: 'v=0 fake-offer\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n' };
  }

  async createAnswer(): Promise<SessionDescription> {
    return { type: 'answer', sdp: 'v=0 fake-answer\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n' };
  }

  addTransceiver(track: MediaStreamTrack): TransceiverLike {
    const transceiver: TransceiverLike = {
      mid: String(this.transceivers.length),
      sender: {
        replaceTrack: async () => {},
        getParameters: () => ({ encodings: [{}] }),
        setParameters: async () => {},
      },
    };
    this.transceivers.push(transceiver);
    return transceiver;
  }

  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
  }

  addEventListener(type: PeerEventType, listener: (event: never) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: PeerEventType, listener: (event: never) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: PeerEventType, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
}

function setup(options: {
  fetchHandler: (url: string, init: RequestInit) => { status: number; value: unknown };
  ticketError?: string;
  withMic?: boolean;
}) {
  const { fetchImpl, calls } = mockFetch(options.fetchHandler);
  const peers: FakePeer[] = [];
  const micTrack = new FakeTrack();
  const manager = new VoiceManager({
    base: 'https://chat.example',
    room: 'test-room',
    identity: 'sekai:user-1',
    authenticated: true,
    ticket: () =>
      options.ticketError
        ? Promise.reject(new VoiceError(options.ticketError))
        : Promise.resolve('ticket-value-0123456789abcdef'),
    fetchImpl,
    peerFactory: (config) => {
      const peer = new FakePeer();
      peer.configuration = config;
      peers.push(peer);
      return peer;
    },
    mediaDevices: options.withMic
      ? {
          getUserMedia: async () => new FakeStream(micTrack),
          enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in' }],
        }
      : undefined,
  });
  return { manager, calls, peers, micTrack };
}

function joinedValue(memberId = 'member-1', members: unknown[] | null = null) {
  return {
    memberId,
    authUntil: Date.now() + 3600_000,
    expiresAt: Date.now() + 90_000,
    snapshot: { revision: 1, members: members ?? [{ memberId, user: { id: 'sekai:user-1', displayName: '我', authenticated: true }, publishing: false, publicationVersion: null, microphone: false }] },
    heartbeatEveryMs: 20000,
  };
}

function voiceAction(url: string): string {
  return url.replace('https://chat.example/api/room/test-room/voice/', '');
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

// --- 用例 -------------------------------------------------------------------

test('uuid 满足后端的 [a-zA-Z0-9_-]{16,80} 约束', () => {
  for (let i = 0; i < 100; i++) {
    assert.match(uuid(), /^[a-zA-Z0-9_-]{16,80}$/);
  }
});

test('opusDtx：给 opus fmtp 补 usedtx=1，保留既有参数', () => {
  const sdp = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 0',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=10; stereo=1',
    'a=rtpmap:0 PCMU/8000',
  ].join('\r\n');
  const result = opusDtx({ type: 'answer', sdp });
  const lines = result.sdp.split('\r\n');
  assert.ok(lines.includes('a=fmtp:111 minptime=10;stereo=1;usedtx=1'));
  assert.equal(lines.filter((line) => line.startsWith('a=fmtp:111')).length, 1);
});

test('opusDtx：没有 fmtp 行时插在 rtpmap 后面', () => {
  const sdp = ['v=0', 'a=rtpmap:111 opus/48000/2'].join('\n');
  const lines = opusDtx({ type: 'answer', sdp }).sdp.split(/\r?\n/);
  assert.deepEqual(lines, ['v=0', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 usedtx=1']);
});

test('join：ticket → join → 应用 snapshot，状态 joined', async () => {
  const { manager, calls } = setup({
    fetchHandler: (url) => {
      const action = voiceAction(url);
      if (action === 'join') return { status: 200, value: joinedValue() };
      return { status: 404, value: { code: 'unknown' } };
    },
  });
  try {
    await manager.join();
    assert.equal(manager.getState().joined, true);
    assert.equal(manager.getState().members.length, 1);
    const joinCall = calls.find((call) => voiceAction(call.url) === 'join');
    assert.ok(joinCall, 'join 请求应发出');
    assert.equal(joinCall.body.ticket, 'ticket-value-0123456789abcdef');
    assert.match(String(joinCall.body.clientId), /^[a-zA-Z0-9_-]{16,80}$/);
  } finally {
    await manager.leave();
  }
});

test('join：ticket 被拒时给出 login_required 提示，不建 membership', async () => {
  const { manager, calls } = setup({
    fetchHandler: () => ({ status: 404, value: {} }),
    ticketError: 'login_required',
  });
  try {
    await manager.join();
    assert.equal(manager.getState().joined, false);
    assert.equal(manager.getState().message, '请先使用 SEKAI Pass 登录。');
    assert.equal(calls.filter((call) => voiceAction(call.url) === 'join').length, 0);
  } finally {
    await manager.leave();
  }
});

test('join：服务端报 room_full 映射到中文提示', async () => {
  const { manager } = setup({
    fetchHandler: (url) => {
      if (voiceAction(url) === 'join') return { status: 409, value: { code: 'room_full' } };
      return { status: 404, value: {} };
    },
  });
  try {
    await manager.join();
    assert.equal(manager.getState().message, '语音房已满，最多 8 人。');
  } finally {
    await manager.leave();
  }
});

test('snapshot 里没有自己 → 自动 leave 并通知服务端', async () => {
  const { manager, calls } = setup({
    fetchHandler: (url) => {
      if (voiceAction(url) === 'join') return { status: 200, value: joinedValue() };
      return { status: 200, value: {} };
    },
  });
  try {
    await manager.join();
    manager.applySnapshot({ revision: 2, members: [] });
    await flush();
    assert.equal(manager.getState().joined, false);
    assert.ok(calls.some((call) => voiceAction(call.url) === 'leave'), 'leave 应发给服务端');
  } finally {
    await manager.leave();
  }
});

test('麦克风冷启动：publisher/start 用 operationId 当 mutationId，ready 后开麦，mute 走 publisher/stop', async () => {
  const { manager, calls, peers, micTrack } = setup({
    withMic: true,
    fetchHandler: (url, init) => {
      const action = voiceAction(url);
      if (action === 'join') return { status: 200, value: joinedValue() };
      if (action === 'ice') return { status: 200, value: { iceServers: [{ urls: 'stun:stun.example' }] } };
      if (action === 'publisher/start') {
        return {
          status: 200,
          value: { operationId: (JSON.parse(String(init.body)) as { mutationId: string }).mutationId, generation: 1, sessionDescription: { type: 'answer', sdp: 'v=0\r\na=rtpmap:111 opus/48000/2\r\n' } },
        };
      }
      if (action === 'publisher/ready' || action === 'publisher/stop') return { status: 200, value: {} };
      return { status: 404, value: {} };
    },
  });
  try {
    await manager.join();
    await manager.microphone();
    assert.equal(manager.getState().microphone, true);
    assert.equal(peers.length, 1);

    const start = calls.find((call) => voiceAction(call.url) === 'publisher/start')!;
    const ready = calls.find((call) => voiceAction(call.url) === 'publisher/ready')!;
    assert.equal(start.body.mid, '0');
    assert.equal(typeof start.body.sessionDescription, 'object');
    // 幂等键：start 用 operationId，ready 换新的 mutationId，但带上 start 的 operationId + generation
    assert.match(String(start.body.mutationId), /^[a-zA-Z0-9_-]{16,80}$/);
    assert.equal(ready.body.operationId, start.body.mutationId);
    assert.equal(ready.body.generation, 1);
    assert.notEqual(ready.body.mutationId, start.body.mutationId);

    // SFU 的 answer 已做 DTX 加工
    const publisherPeer = peers[0];
    assert.ok(publisherPeer.remoteDescription?.sdp.includes('usedtx=1'));

    manager.mute();
    await flush();
    assert.equal(manager.getState().microphone, false);
    assert.equal(micTrack.readyState, 'ended');
    assert.ok(peers[0].closed, '关麦后发布 PC 应关闭');
    const stop = calls.find((call) => voiceAction(call.url) === 'publisher/stop')!;
    assert.equal(stop.body.operationId, start.body.mutationId, 'stop 要带上 start 的 operationId');
  } finally {
    await manager.leave();
  }
});

test('订阅他人：subscriptions → setRemote(offer) → renegotiate(answer)', async () => {
  const other = {
    memberId: 'member-2',
    user: { id: 'sekai:user-2', displayName: '对方', authenticated: true },
    publishing: true,
    publicationVersion: 'pub-v1',
    microphone: true,
  };
  const { manager, calls, peers } = setup({
    fetchHandler: (url, init) => {
      const action = voiceAction(url);
      if (action === 'join') return { status: 200, value: joinedValue('member-1', [joinedValue('member-1').snapshot.members[0], other]) };
      if (action === 'ice') return { status: 200, value: { iceServers: [] } };
      if (action === 'subscriptions') {
        return {
          status: 200,
          value: {
            operationId: (JSON.parse(String(init.body)) as { mutationId: string }).mutationId,
            generation: 1,
            sessionDescription: { type: 'offer', sdp: 'v=0 receiver-offer' },
            tracks: [{ mid: '0', memberId: 'member-2' }],
            requiresImmediateRenegotiation: true,
          },
        };
      }
      if (action === 'renegotiate') return { status: 200, value: {} };
      return { status: 404, value: {} };
    },
  });
  try {
    await manager.join();
    await manager.sync();
    const subs = calls.find((call) => voiceAction(call.url) === 'subscriptions')!;
    assert.deepEqual(subs.body.memberIds, ['member-2']);
    assert.equal(peers.length, 1, '接收端 PC 应建好');
    assert.equal(peers[0].remoteDescription?.sdp, 'v=0 receiver-offer');
    const reneg = calls.find((call) => voiceAction(call.url) === 'renegotiate')!;
    assert.equal(reneg.body.operationId, subs.body.mutationId);
    // snapshot 没变化时不会重复订阅
    const before = calls.filter((call) => voiceAction(call.url) === 'subscriptions').length;
    await manager.sync();
    assert.equal(calls.filter((call) => voiceAction(call.url) === 'subscriptions').length, before);
  } finally {
    await manager.leave();
  }
});

test('setVolume 落进 Playback：加入前设置也对后来的轨道生效', async () => {
  const volumes: Record<string, number> = {};
  const other = {
    memberId: 'member-2',
    user: { id: 'sekai:user-2', displayName: '对方', authenticated: true },
    publishing: true,
    publicationVersion: 'pub-v1',
    microphone: true,
  };
  const { manager, peers } = setup({
    fetchHandler: (url) => {
      const action = voiceAction(url);
      if (action === 'join') return { status: 200, value: joinedValue('member-1', [joinedValue('member-1').snapshot.members[0], other]) };
      if (action === 'ice') return { status: 200, value: { iceServers: [] } };
      if (action === 'subscriptions') {
        return {
          status: 200,
          value: {
            operationId: 'op-1',
            generation: 1,
            sessionDescription: { type: 'offer', sdp: 'v=0' },
            tracks: [{ mid: '0', memberId: 'member-2' }],
            requiresImmediateRenegotiation: true,
          },
        };
      }
      if (action === 'renegotiate') return { status: 200, value: {} };
      return { status: 404, value: {} };
    },
  });
  manager.setVolume('member-2', 0.3);
  try {
    await manager.join();
    await manager.sync();
    // 模拟 SFU 推轨：track 事件带 mid → 映射到 member-2
    const track = new FakeTrack();
    peers[0].emit('track', { track, transceiver: { mid: '0' } });
    // 没注入 playbackFactory 时落到 track.setVolume
    assert.equal(track.volume, 0.3);
    manager.setVolume('member-2', 0.8);
    assert.equal(track.volume, 0.8);
    assert.equal(volumes['member-2'], undefined);
  } finally {
    await manager.leave();
  }
});
