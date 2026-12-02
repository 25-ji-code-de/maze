/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReconnectGate, retryAfterFromFrame } from '../src/net/rate-limit.ts';

test('defer 把闸关到秒数之后；remaining/blocked 同步反映', () => {
  const gate = new ReconnectGate();
  assert.equal(gate.blocked, false);
  gate.defer(30);
  assert.equal(gate.blocked, true);
  const remaining = gate.remaining();
  assert.ok(remaining > 25_000 && remaining <= 30_000, `remaining=${remaining}`);
});

test('多次 defer 取最晚时刻，不回缩', () => {
  const gate = new ReconnectGate();
  gate.defer(60);
  const first = gate.remaining();
  gate.defer(10);
  assert.ok(gate.remaining() >= first - 1000, '短冷却不能覆盖长冷却');
  gate.defer(120);
  assert.ok(gate.remaining() > 100_000, '长冷却应延后');
});

test('上限3600秒（对齐上游 deferReconnect）', () => {
  const gate = new ReconnectGate();
  gate.defer(999_999);
  assert.ok(gate.remaining() <= 3600_000);
});

test('非正数/非有限值不生效', () => {
  const gate = new ReconnectGate();
  gate.defer(0);
  gate.defer(-5);
  gate.defer(Number.NaN);
  assert.equal(gate.blocked, false);
});

test('retryAfterFromFrame：reconnectAfter 优先于 retryAfter', () => {
  assert.equal(retryAfterFromFrame({ reconnectAfter: 42, retryAfter: 7 }), 42);
  assert.equal(retryAfterFromFrame({ retryAfter: 7 }), 7);
  assert.equal(retryAfterFromFrame({ code: 'rate_limited' }), null);
  assert.equal(retryAfterFromFrame({ retryAfter: 0 }), null);
  assert.equal(retryAfterFromFrame({ retryAfter: '30' }), null, '字符串不算数');
});
