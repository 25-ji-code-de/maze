/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 房间纯逻辑单测：输入解析（id / 链接 / 邀请）、错误文案、分页游标。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RoomError,
  legacyRoomLabel,
  parseRoomTarget,
  publicCursor,
  roomErrorMessage,
} from '../src/net/rooms/types.ts';

const MANAGED = 'r_178c18a3bac046a3b5ddbd067ebe48fb';
const SECRET = 'f13059c297e74217b0db6c8cec4183fcdaa623ce77be4f62b7c73fd8a534bdd3';
const LEGACY = 'a'.repeat(64);

test('parseRoomTarget：官方频道名与 64 位私密房都走旧协议', () => {
  assert.deepEqual(parseRoomTarget('nightcord-default'), { kind: 'legacy', id: 'nightcord-default' });
  assert.deepEqual(parseRoomTarget(` ${LEGACY} `), { kind: 'legacy', id: LEGACY });
});

test('parseRoomTarget：r_ 房间 id', () => {
  assert.deepEqual(parseRoomTarget(MANAGED), { kind: 'managed', id: MANAGED });
});

test('parseRoomTarget：完整邀请链接拆出 id 与 secret', () => {
  const link = `https://nightcord.de5.net/?room=${MANAGED}#invite=${SECRET}`;
  assert.deepEqual(parseRoomTarget(link), { kind: 'managed', id: MANAGED, secret: SECRET });
});

test('parseRoomTarget：只带 ?room= 的分享链接', () => {
  assert.deepEqual(parseRoomTarget(`https://nightcord.de5.net/?room=${MANAGED}`), {
    kind: 'managed',
    id: MANAGED,
  });
});

test('parseRoomTarget：非法输入返回 null', () => {
  assert.equal(parseRoomTarget(''), null);
  assert.equal(parseRoomTarget('r_xyz'), null);
  assert.equal(parseRoomTarget('https://nightcord.de5.net/'), null);
  // secret 不是 64 hex 时忽略，仍然按普通房间处理
  assert.deepEqual(parseRoomTarget(`${MANAGED}#invite=abc`), { kind: 'managed', id: MANAGED });
});

test('roomErrorMessage：已知码有中文，未知码回退', () => {
  assert.equal(roomErrorMessage('room_full'), '房间人数已满。');
  assert.equal(roomErrorMessage('not_found'), '无法访问此房间。');
  assert.equal(roomErrorMessage('invite_unavailable'), '邀请链接已失效。');
  assert.equal(roomErrorMessage('nope'), '操作未完成，请检查网络后重试。');
  assert.equal(roomErrorMessage(undefined), '操作未完成，请检查网络后重试。');
});

test('RoomError 携带 code/status/retryAfter', () => {
  const error = new RoomError('message_repeated', 429, 60);
  assert.equal(error.code, 'message_repeated');
  assert.equal(error.status, 429);
  assert.equal(error.retryAfter, 60);
  assert.equal(error.name, 'RoomError');
});

test('publicCursor：合法游标原样返回，非法/空返回 null', () => {
  assert.equal(publicCursor({ rooms: [], cursor: '1796991813068:r_abc' }), '1796991813068:r_abc');
  assert.equal(publicCursor({ rooms: [], cursor: null }), null);
  assert.equal(publicCursor({ rooms: [] }), null);
  assert.equal(publicCursor({ rooms: [], cursor: '' }), null);
  assert.equal(publicCursor({ rooms: [], cursor: 'x'.repeat(201) }), null);
});

test('legacyRoomLabel：两个旧频道用上游硬编码的显示名，其余回落到 id', () => {
  assert.equal(legacyRoomLabel('nightcord-default'), '作业');
  assert.equal(legacyRoomLabel('nightcord-test'), '测试');
  assert.equal(legacyRoomLabel('nightcord-roleplay'), 'nightcord-roleplay');
  assert.equal(legacyRoomLabel('a'.repeat(64)), 'a'.repeat(64));
});
