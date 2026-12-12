/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 好友纯逻辑单测：排序、计数、关系回写、错误文案。
 * 不 import manager（它拉 config → expo-sqlite，node 里跑不了）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SocialError,
  applyRelation,
  friendCount,
  friendErrorMessage,
  incomingCount,
  sortPeople,
  type FriendPerson,
} from '../src/net/friends/types.ts';

function person(id: string, displayName: string, state: FriendPerson['state']): FriendPerson {
  return { profile: { id, displayName }, state, requestId: state === 'none' ? null : `req-${id}` };
}

test('sortPeople：待处理（incoming→outgoing）在前，好友其次，同组按昵称', () => {
  const list = [
    person('sekai:3', '丙', 'friends'),
    person('sekai:1', '乙', 'outgoing'),
    person('sekai:2', '丁', 'incoming'),
    person('sekai:4', '甲', 'friends'),
  ];
  assert.deepEqual(
    sortPeople(list).map((item) => item.profile.id),
    ['sekai:2', 'sekai:1', 'sekai:3', 'sekai:4'],
  );
});

test('incomingCount / friendCount：只数对应状态', () => {
  const list = [
    person('a', 'A', 'incoming'),
    person('b', 'B', 'incoming'),
    person('c', 'C', 'friends'),
    person('d', 'D', 'outgoing'),
  ];
  assert.equal(incomingCount(list), 2);
  assert.equal(friendCount(list), 1);
});

test('applyRelation：接受后变 friends 并保留 requestId 替换', () => {
  const list = [person('a', 'A', 'incoming')];
  const next = applyRelation(list, 'a', 'friends', 'req-new');
  assert.equal(next[0].state, 'friends');
  assert.equal(next[0].requestId, 'req-new');
});

test('applyRelation：none 表示关系结束，直接从列表移除', () => {
  const list = [person('a', 'A', 'incoming'), person('b', 'B', 'friends')];
  assert.deepEqual(
    applyRelation(list, 'a', 'none', null).map((item) => item.profile.id),
    ['b'],
  );
});

test('applyRelation：不改动其他人的条目', () => {
  const list = [person('a', 'A', 'outgoing'), person('b', 'B', 'friends')];
  const next = applyRelation(list, 'a', 'none', null);
  assert.equal(next.length, 1);
  assert.equal(next[0].state, 'friends');
});

test('friendErrorMessage：已知码有中文文案，未知码回退通用句', () => {
  assert.equal(friendErrorMessage('request_cooldown'), '对方刚拒绝过，24 小时内不能再次请求。');
  assert.equal(friendErrorMessage('friends_full'), '你或对方的好友数量已满。');
  assert.equal(friendErrorMessage('nope_xyz'), '操作未完成，请检查网络后重试。');
  assert.equal(friendErrorMessage(undefined), '操作未完成，请检查网络后重试。');
});

test('SocialError 携带 code/status 且 message 走文案表', () => {
  const error = new SocialError('relationship_changed', 409);
  assert.equal(error.code, 'relationship_changed');
  assert.equal(error.status, 409);
  assert.equal(error.message, '关系已经变化，请刷新后重试。');
  assert.equal(error.name, 'SocialError');
});
