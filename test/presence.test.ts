/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPresence, type Member, readPresence } from '../src/sekai/presence.ts';

// 线上帧里的形状
const user = (id: string, displayName: string, authenticated = false) => ({
  id,
  displayName,
  authenticated,
  avatarUrl: null,
});

// 我们内部存的形状
const member = (id: string, name: string, authenticated = false): Member => ({
  id,
  name,
  authenticated,
  avatarUrl: null,
});

test('joined 按加入顺序追加，重复加入不会出现两条', () => {
  let members: Member[] = [];
  members = applyPresence(members, { kind: 'joined', user: user('a', '甲') });
  members = applyPresence(members, { kind: 'joined', user: user('b', '乙') });
  assert.deepEqual(members.map((m) => m.name), ['甲', '乙']);

  members = applyPresence(members, { kind: 'joined', user: user('a', '甲') });
  assert.equal(members.length, 2);
});

test('quit 按 userId 移除', () => {
  let members = [member('a', '甲'), member('b', '乙')];
  members = applyPresence(members, { kind: 'quit', userId: 'a' });
  assert.deepEqual(members.map((m) => m.id), ['b']);
  // 移除不存在的人不改变数组
  const same = applyPresence(members, { kind: 'quit', userId: 'zzz' });
  assert.equal(same, members);
});

test('profile 帧就地更新昵称与徽章，不改变顺序', () => {
  const members = [member('a', '甲'), member('b', '乙')];
  const next = applyPresence(members, {
    kind: 'profile',
    user: { id: 'a', displayName: '甲改名了', authenticated: true },
  });
  assert.deepEqual(next.map((m) => m.name), ['甲改名了', '乙']);
  assert.equal(next[0].authenticated, true);
});

test('内容没变化时返回同一个数组引用（避免无谓渲染）', () => {
  const members = [{ id: 'a', name: '甲', authenticated: false, avatarUrl: null }];
  const same = applyPresence(members, { kind: 'profile', user: user('a', '甲') });
  assert.equal(same, members);
});

test('没有 id 的帧一律忽略', () => {
  const members: Member[] = [];
  assert.deepEqual(applyPresence(members, { kind: 'joined', user: { displayName: '无名' } }), []);
});

test('readPresence 三种帧都能认出来', () => {
  assert.deepEqual(readPresence({ joined: '甲', user: { id: 'a' } }), {
    kind: 'joined',
    user: { id: 'a' },
  });
  assert.deepEqual(readPresence({ quit: '甲', userId: 'a' }), { kind: 'quit', userId: 'a', name: '甲' });
  assert.deepEqual(readPresence({ type: 'profile', user: { id: 'a' } }), {
    kind: 'profile',
    user: { id: 'a' },
  });
  // 消息帧与其它帧不算 presence
  assert.equal(readPresence({ name: '甲', message: 'hi', timestamp: 1 }), null);
  assert.equal(readPresence({ ready: true }), null);
  assert.equal(readPresence({ quit: '甲' }), null); // 没有 userId 无法定位
});
