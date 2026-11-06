/*
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { StoredMessage } from '../src/db.ts';
import { chatStore } from '../src/store.ts';

const OLD = 'ws://192.168.1.5:8787/v1/ws';
const NEW = 'wss://relay.cellenvia.cc/v1/ws';

function message(
  source: string,
  seq: number,
  ts: number,
  body: string,
  self = false,
  sender = 'someone',
): StoredMessage {
  return { source, room: 'nightcord-default', seq, ts, sender, body, self };
}

beforeEach(() => chatStore.reset());

test('换上游后旧记录还在，新消息排在后面', () => {
  chatStore.mergeMessages([message(OLD, 1, 1000, 'old-1'), message(OLD, 2, 2000, 'old-2')]);
  // 新上游 seq 从 1 重新编号，不能顶掉旧上游的 seq 1/2
  chatStore.mergeMessages([message(NEW, 1, 3000, 'new-1'), message(NEW, 2, 4000, 'new-2')]);
  assert.deepEqual(
    chatStore.getState().messages.map((m) => m.body),
    ['old-1', 'old-2', 'new-1', 'new-2'],
  );
});

test('两台上游回放同一条上游消息时只留一条', () => {
  chatStore.mergeMessages([message(OLD, 7, 5000, '同一句')]);
  chatStore.mergeMessages([message(NEW, 1, 5000, '同一句')]);
  const messages = chatStore.getState().messages;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].body, '同一句');
});

test('历史回放不会把「我发的」标记弄丢', () => {
  // 自己发的消息在历史回放里 self 会变回 false，但 sender 仍是自己的上游昵称
  chatStore.mergeMessages([message(OLD, 7, 5000, '我发的话', true, 'LimeadeYin')]);
  chatStore.mergeMessages([message(NEW, 1, 5000, '我发的话', false, 'LimeadeYin')]);
  assert.equal(chatStore.getState().messages[0].self, true);
});

test('同一上游重复收同一 seq 不会堆两条', () => {
  chatStore.mergeMessages([message(NEW, 3, 6000, 'once')]);
  chatStore.mergeMessages([message(NEW, 3, 6000, 'once')]);
  assert.equal(chatStore.getState().messages.length, 1);
});

test('切房间后迟到的旧房间消息不会混进来', () => {
  chatStore.set({ activeRoom: 'nightcord-test' });
  chatStore.mergeMessages([
    { source: 'wss://relay', room: 'nightcord-default', seq: 20, ts: 7000, sender: 'LimeadeYin', body: '别的房间', self: true },
    { source: 'wss://relay', room: 'nightcord-test', seq: 13, ts: 7100, sender: 'someone', body: '这个房间', self: false },
  ]);
  assert.deepEqual(
    chatStore.getState().messages.map((m) => m.body),
    ['这个房间'],
  );
});
