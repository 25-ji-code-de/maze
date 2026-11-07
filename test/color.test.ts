/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LUMINANCE_FLOOR, ensureLuminance, relativeLuminance, textColor } from '../src/sekai/color.ts';

test('WCAG 相对亮度按 0.2126/0.7152/0.0722 加权', () => {
  assert.equal(relativeLuminance('#000000'), 0);
  assert.equal(relativeLuminance('#ffffff'), 1);
  assert.ok(Math.abs(relativeLuminance('#ff0000') - 0.2126) < 1e-6);
});

test('亮度过低的颜色掺白提亮（保色相）', () => {
  // 纯黑掺 60% 白 → 每通道 153
  assert.equal(ensureLuminance('#000000'), '#999999');
  // 红色只有 0.21 的亮度，红通道不动、另外两通道抬到 153
  assert.equal(ensureLuminance('#ff0000'), '#ff9999');
});

test('已经够亮的颜色不动', () => {
  assert.equal(ensureLuminance('#ffffff'), '#ffffff');
  assert.equal(ensureLuminance('#aabbcc'), '#aabbcc');
  // 0.475 刚好跨过阈值
  assert.ok(relativeLuminance('#ff5555') > LUMINANCE_FLOOR);
  assert.equal(ensureLuminance('#ff5555'), '#ff5555');
});

test('三位简写会展开，大小写归一', () => {
  assert.equal(textColor('#ABC'), '#aabbcc');
  assert.equal(textColor('#AbC'), '#aabbcc');
});

test('不带 # 的写法也认', () => {
  assert.equal(textColor('330000'), '#ad9999');
});

test('preserve 跳过补光（truecolor）', () => {
  assert.equal(textColor('#330000', true), '#330000');
  assert.equal(textColor('#ABC', true), '#aabbcc');
});

test('非法 hex 回退白色', () => {
  assert.equal(textColor('#12345'), '#ffffff');
  assert.equal(textColor('#gggggg'), '#ffffff');
  assert.equal(textColor(''), '#ffffff');
});
