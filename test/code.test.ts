/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasHighlight, parseLineSpec } from '../src/sekai/code.ts';

test('单行与区间混写（规范 §4.8 的 1,3-5,12）', () => {
  assert.deepEqual([...parseLineSpec('1,3-5,12')].sort((a, b) => a - b), [1, 3, 4, 5, 12]);
});

test('区间两端都含，空格可有可无', () => {
  assert.deepEqual([...parseLineSpec('2-3')].sort((a, b) => a - b), [2, 3]);
  assert.deepEqual([...parseLineSpec('2 - 3')].sort((a, b) => a - b), [2, 3]);
});

test('重复与乱序会收敛', () => {
  assert.deepEqual([...parseLineSpec('3,1,3,1-2')].sort((a, b) => a - b), [1, 2, 3]);
});

test('坏输入当没说，不抛错', () => {
  assert.equal(parseLineSpec('').size, 0);
  assert.equal(parseLineSpec(undefined).size, 0);
  assert.equal(parseLineSpec('abc').size, 0);
  assert.equal(parseLineSpec('0').size, 0);
  assert.equal(parseLineSpec('5-2').size, 0);
  assert.deepEqual([...parseLineSpec('1,,2')].sort((a, b) => a - b), [1, 2]);
});

test('过大的区间会被截断，避免卡界面', () => {
  const spec = parseLineSpec('1-999999');
  assert.equal(spec.size, 1000);
  assert.ok(spec.has(1000));
  assert.ok(!spec.has(1001));
});

test('hasHighlight 只有真的有行号时才为真', () => {
  assert.equal(hasHighlight('1-2'), true);
  assert.equal(hasHighlight('x'), false);
  assert.equal(hasHighlight(undefined), false);
});
