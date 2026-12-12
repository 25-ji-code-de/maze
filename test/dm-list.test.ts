/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 私信列表视图模型单测：状态文案、三过滤器、请求计数。
 * 对齐上游 js/ui/direct-messages.js。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dmDetail,
  filterConversations,
  isReceived,
  pendingRequestCount,
} from '../src/net/dm/list.ts';
import type { DmConversation } from '../src/net/dm/types.ts';

const ME = 'sekai:me';
const PEER = 'sekai:peer';

function conv(partial: Partial<DmConversation> = {}): DmConversation {
  return {
    id: 'a',
    ownerId: ME,
    peer: { id: PEER, displayName: '对方' },
    version: 1,
    state: 'none',
    initiator: null,
    refuseIncoming: false,
    lastSeq: 1,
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

test('isReceived：只有对方发起、且还没被我处理才算收到', () => {
  assert.equal(isReceived(conv({ state: 'pending', initiator: PEER }), ME), true);
  assert.equal(isReceived(conv({ state: 'rejected', initiator: PEER }), ME), true);
  assert.equal(isReceived(conv({ state: 'pending', initiator: ME }), ME), false);
  assert.equal(isReceived(conv({ state: 'accepted', initiator: PEER }), ME), false);
  assert.equal(isReceived(conv({ state: 'none', initiator: null }), ME), false);
});

test('dmDetail：按状态推导第二行文案', () => {
  assert.equal(dmDetail(conv({ hidden: true }), ME), '已隐藏 · 消息仍会保存');
  assert.equal(dmDetail(conv({ state: 'pending', initiator: ME }), ME), '等待对方接受');
  assert.equal(dmDetail(conv({ state: 'pending', initiator: PEER }), ME), '收到私信请求');
  assert.equal(dmDetail(conv({ state: 'rejected', initiator: ME }), ME), '请求已拒绝');
  assert.equal(dmDetail(conv({ state: 'rejected', initiator: PEER }), ME), '你拒绝了此请求');
  assert.equal(dmDetail(conv({ refuseIncoming: true }), ME), '已拒收对方的新消息');
});

test('dmDetail：接受后显示 @用户名，没有用户名就写「私信」', () => {
  assert.equal(
    dmDetail(conv({ state: 'accepted', peer: { id: PEER, displayName: '对方', username: 'peer' } }), ME),
    '@peer',
  );
  assert.equal(dmDetail(conv({ state: 'accepted' }), ME), '私信');
});

test('filterConversations：全部排除隐藏与收到的请求', () => {
  const list = [
    conv({ id: 'plain' }),
    conv({ id: 'hidden', hidden: true }),
    conv({ id: 'incoming', state: 'pending', initiator: PEER }),
    conv({ id: 'outgoing', state: 'pending', initiator: ME }),
    conv({ id: 'accepted', state: 'accepted', initiator: PEER }),
  ];
  assert.deepEqual(
    filterConversations(list, 'all', ME).map((item) => item.id),
    ['plain', 'outgoing', 'accepted'],
  );
  assert.deepEqual(
    filterConversations(list, 'requests', ME).map((item) => item.id),
    ['incoming'],
  );
  assert.deepEqual(
    filterConversations(list, 'hidden', ME).map((item) => item.id),
    ['hidden'],
  );
});

test('pendingRequestCount：只数未隐藏、待处理、由对方发起的请求', () => {
  const list = [
    conv({ id: 'a', state: 'pending', initiator: PEER }),
    conv({ id: 'b', state: 'pending', initiator: PEER }),
    conv({ id: 'c', state: 'pending', initiator: ME }),
    conv({ id: 'd', state: 'rejected', initiator: PEER }),
    conv({ id: 'e', state: 'pending', initiator: PEER, hidden: true }),
  ];
  assert.equal(pendingRequestCount(list, ME), 2);
});
