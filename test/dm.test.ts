/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * DM 纯逻辑单测：合并时钟、未读、错误文案、排序。
 * 不碰网络/原生/SQLite。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DmError,
  dmErrorMessage,
  mergeConversation,
  sortConversations,
  totalUnread,
  type DmConversation,
} from '../src/net/dm/types.ts';

function conv(partial: Partial<DmConversation> & { id: string }): DmConversation {
  return {
    ownerId: 'sekai:me',
    peer: { id: 'sekai:peer', displayName: '对方' },
    version: 1,
    state: 'none',
    initiator: null,
    refuseIncoming: false,
    lastSeq: 0,
    incoming: 0,
    updatedAt: 1000,
    lastSenderId: null,
    hidden: false,
    readSeq: 0,
    readIncoming: 0,
    unread: 0,
    ...partial,
  };
}

test('mergeConversation：账号 revision 回退时不覆盖新状态', () => {
  const previous = conv({ id: 'a', version: 5, incoming: 3, readIncoming: 1, _revision: 10 });
  const older = conv({ id: 'a', version: 4, incoming: 1, hidden: false });
  const next = mergeConversation(previous, older, 9);
  assert.equal(next._revision, 10);
  assert.equal(next.incoming, 3);
});

test('mergeConversation：readSeq/readIncoming 只增不减', () => {
  const previous = conv({ id: 'a', readSeq: 10, readIncoming: 5, incoming: 8 });
  const incoming = conv({ id: 'a', readSeq: 3, readIncoming: 2, incoming: 8, hidden: false });
  const next = mergeConversation(previous, incoming, 1);
  assert.equal(next.readSeq, 10);
  assert.equal(next.readIncoming, 5);
  assert.equal(next.unread, 3);
});

test('mergeConversation：房间 version 更高时用新元数据，但个人偏好跟 revision 时钟', () => {
  const previous = conv({ id: 'a', version: 2, hidden: true, readSeq: 7, _revision: 1 });
  const incoming = conv({ id: 'a', version: 3, hidden: false, readSeq: 0, incoming: 4 });
  const next = mergeConversation(previous, incoming, 2);
  assert.equal(next.version, 3);
  // revision 更高 → personal 来自 incoming，hidden=false
  assert.equal(next.hidden, false);
  assert.equal(next.readSeq, 7);
  assert.equal(next.unread, 4);
});

test('mergeConversation：hidden 时 unread 强制 0', () => {
  const next = mergeConversation(undefined, conv({ id: 'a', incoming: 9, hidden: true }), 1);
  assert.equal(next.unread, 0);
});

test('mergeConversation：不带 revision 时个人偏好沿用旧值', () => {
  const previous = conv({ id: 'a', hidden: true, readSeq: 4, version: 1 });
  const incoming = conv({ id: 'a', hidden: false, readSeq: 0, version: 2, incoming: 2 });
  const next = mergeConversation(previous, incoming, 0);
  assert.equal(next.hidden, true);
  assert.equal(next.version, 2);
});

test('sortConversations：updatedAt 降序，同分按 id', () => {
  const list = [
    conv({ id: 'b', updatedAt: 100 }),
    conv({ id: 'a', updatedAt: 200 }),
    conv({ id: 'c', updatedAt: 100 }),
  ];
  const sorted = sortConversations(list);
  assert.deepEqual(
    sorted.map((item) => item.id),
    ['a', 'c', 'b'],
  );
});

test('totalUnread：隐藏会话不计', () => {
  const list = [
    conv({ id: 'a', unread: 3, hidden: false }),
    conv({ id: 'b', unread: 5, hidden: true }),
    conv({ id: 'c', unread: 2, hidden: false }),
  ];
  assert.equal(totalUnread(list), 5);
});

test('dmErrorMessage：已知码有中文文案，未知码回退通用句', () => {
  assert.equal(dmErrorMessage('login_required'), '登录已失效，请重新登录 SEKAI Pass。');
  assert.equal(dmErrorMessage('request_pending'), '私信请求尚未接受，暂时不能继续发送。');
  assert.equal(dmErrorMessage('nope_xyz'), '操作未完成，请检查网络后重试。');
  assert.equal(dmErrorMessage(undefined), '操作未完成，请检查网络后重试。');
});

test('DmError 携带 code/status 且 message 走文案表', () => {
  const error = new DmError('recipient_refused', 403);
  assert.equal(error.code, 'recipient_refused');
  assert.equal(error.status, 403);
  assert.equal(error.message, '对方已拒收，消息未发送。');
  assert.equal(error.name, 'DmError');
});
