/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileSizeLabel, formatTime } from '../src/sekai/format.ts';

test('文件体积 ≥1024 kB 转 MB', () => {
  assert.equal(fileSizeLabel('12'), '12 kB');
  assert.equal(fileSizeLabel('1023'), '1023 kB');
  assert.equal(fileSizeLabel('2048'), '2.0 MB');
  assert.equal(fileSizeLabel('1536'), '1.5 MB');
  // 缺省/非法值不显示
  assert.equal(fileSizeLabel(undefined), '');
  assert.equal(fileSizeLabel(''), '');
  assert.equal(fileSizeLabel('abc'), '');
});

test('时长是 m:ss，秒补零', () => {
  assert.equal(formatTime(5), '0:05');
  assert.equal(formatTime(59), '0:59');
  assert.equal(formatTime(60), '1:00');
  assert.equal(formatTime(125), '2:05');
  assert.equal(formatTime('90'), '1:30');
  // 负值/非法值不显示
  assert.equal(formatTime(0), '');
  assert.equal(formatTime(-3), '');
  assert.equal(formatTime(undefined), '');
});
