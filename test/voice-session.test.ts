/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VoiceSession, type VoiceBridge } from '../src/voice/session.ts';
import type { PeerConnectionLike, PeerEventType, SessionDescription, TransceiverLike } from '../src/voice/types.ts';
import { chatStore } from '../src/store.ts';

// RN 会预定义 __DEV__；node 测试里没有，语音管理器的诊断日志要判它
(globalThis as { __DEV__?: boolean }).__DEV__ = false;

class StubPeer implements PeerConnectionLike {
  connectionState: PeerConnectionLike['connectionState'] = 'new';
  iceGatheringState: PeerConnectionLike['iceGatheringState'] = 'complete';
  signalingState = 'stable';
  localDescription: SessionDescription | null = null;
  setConfiguration(): void {}
  async setRemoteDescription(): Promise<void> {
    this.connectionState = 'connected';
  }
  async setLocalDescription(): Promise<void> {}
  async createOffer(): Promise<SessionDescription> {
    return { type: 'offer', sdp: 'v=0' };
  }
  async createAnswer(): Promise<SessionDescription> {
    return { type: 'answer', sdp: 'v=0' };
  }
  addTransceiver(): TransceiverLike {
    return { mid: '0', sender: { replaceTrack: async () => {}, getParameters: () => ({}), setParameters: async () => {} } };
  }
  close(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

function voiceAction(url: string): string {
  return url.replace('https://chat.example/api/room/test-room/voice/', '');
}

function joinedValue(memberId = 'member-1') {
  return {
    memberId,
    authUntil: Date.now() + 3600_000,
    expiresAt: Date.now() + 90_000,
    snapshot: {
      revision: 1,
      members: [{ memberId, user: { id: 'sekai:user-1', displayName: '我', authenticated: true }, publishing: false, publicationVersion: null, microphone: false }],
    },
    heartbeatEveryMs: 20000,
  };
}

function renewedValue() {
  return { authUntil: Date.now() + 3600_000, expiresAt: Date.now() + 90_000 };
}

type BridgeOptions = {
  profile?: { id: string; authenticated: boolean } | null;
  fetchHandler?: (url: string, init: RequestInit) => { status: number; value: unknown };
};

function setup(options: BridgeOptions = {}) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const tickets: string[] = [];
  let stateHandler: ((snapshot: unknown) => void) | null = null;
  const sessionListeners = new Set<() => void>();
  const bridge: VoiceBridge = {
    voiceBase: () => 'https://chat.example',
    webOrigin: () => 'https://nightcord.example',
    currentProfile: () => options.profile ?? { id: 'sekai:user-1', authenticated: true },
    requestVoiceTicket: async (room) => {
      tickets.push(room);
      return 'ticket-value-0123456789abcdef';
    },
    setVoiceStateHandler: (handler) => {
      stateHandler = handler;
    },
    onSessionUpdated: (listener) => {
      sessionListeners.add(listener);
      return () => sessionListeners.delete(listener);
    },
  };
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    const handler = options.fetchHandler ?? ((u: string) => (voiceAction(u) === 'join' ? { status: 200, value: joinedValue() } : { status: 404, value: {} }));
    const { status, value } = handler(url, init ?? {});
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const session = new VoiceSession(bridge, {
    fetchImpl,
    peerFactory: () => new StubPeer(),
  });
  return { session, calls, tickets, stateHandler: () => stateHandler, fireSessionUpdated: () => sessionListeners.forEach((listener) => listener()) };
}

test('attach 装配身份并接管 voice:state；join 走 bridge 的 ticket', async () => {
  const { session, tickets, stateHandler } = setup();
  try {
    const manager = session.attach('test-room');
    await manager.join();
    assert.equal(manager.getState().joined, true);
    assert.deepEqual(tickets, ['test-room']);

    // voice:state 快照经 bridge 喂进来：有自己 → 保持 joined
    stateHandler()?.({
      revision: 2,
      members: [{ memberId: 'member-1', user: { id: 'sekai:user-1', displayName: '我', authenticated: true }, publishing: false, publicationVersion: null, microphone: false }],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(manager.getState().joined, true);
    assert.equal(manager.getState().members.length, 1);
  } finally {
    session.destroy();
  }
});

test('voice:state 快照没自己 → 自动 leave', async () => {
  const { session, stateHandler } = setup();
  try {
    const manager = session.attach('test-room');
    await manager.join();
    stateHandler()?.({ revision: 2, members: [] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(manager.getState().joined, false);
  } finally {
    session.destroy();
  }
});

test('身份变化（identityId 变化）→ 旧 membership 作废 leave', async () => {
  const { session, calls } = setup();
  try {
    chatStore.set({ identityId: 'sekai:user-1' });
    const manager = session.attach('test-room');
    await manager.join();
    assert.equal(manager.getState().joined, true);
    chatStore.set({ identityId: 'sekai:user-2' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(manager.getState().joined, false, '换身份后应自动 leave');
    assert.ok(calls.some((call) => voiceAction(call.url) === 'leave'), 'leave 应发给服务端');
  } finally {
    chatStore.set({ identityId: '' });
    session.destroy();
  }
});

test('聊天层换证（onSessionUpdated）→ 已加入时 renew 续约', async () => {
  const { session, tickets, calls, fireSessionUpdated } = setup({
    fetchHandler: (url) => {
      const action = voiceAction(url);
      if (action === 'join') return { status: 200, value: joinedValue() };
      if (action === 'renew') return { status: 200, value: renewedValue() };
      return { status: 404, value: {} };
    },
  });
  try {
    const manager = session.attach('test-room');
    await manager.join();
    assert.equal(manager.getState().joined, true);
    const joins = calls.filter((call) => voiceAction(call.url) === 'join').length;

    fireSessionUpdated();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // renew = 再要一张 ticket + 一次 renew 请求；不会重复 join
    assert.equal(tickets.length, 2, 'renew 应再申请一张 ticket');
    assert.ok(calls.some((call) => voiceAction(call.url) === 'renew'), '应发 renew 请求');
    assert.equal(calls.filter((call) => voiceAction(call.url) === 'join').length, joins, '不应重复 join');
    assert.equal(manager.getState().joined, true);
  } finally {
    session.destroy();
  }
});
