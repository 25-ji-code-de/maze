/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESOURCE_BASE, STICKER_DIR, STORAGE_BASE, descBool, resolveResource, stampSource } from '../src/sekai/resolve.ts';

// 上游 sekai-renderer.js:750-774 / 1277-1296 的行为
const UUID = '5f0c9c1e-9a3b-4d2e-8f1a-1c2d3e4f5a6b';

test('绝对地址原样返回', () => {
  assert.equal(resolveResource('https://example.com/a.png', 'image'), 'https://example.com/a.png');
  assert.equal(resolveResource('//cdn.example.com/a.png', 'image'), '//cdn.example.com/a.png');
  assert.equal(resolveResource('data:image/png;base64,AAAA', 'image'), 'data:image/png;base64,AAAA');
});

test('纯 UUID 按类型落到不同目录', () => {
  assert.equal(resolveResource(UUID, 'image'), `${RESOURCE_BASE}/images/${UUID}`);
  assert.equal(resolveResource(UUID, 'sticker'), `${RESOURCE_BASE}/stickers/${UUID}`);
  assert.equal(resolveResource(UUID, 'file'), `${RESOURCE_BASE}/files/${UUID}`);
});

test('老式存储键落到存储站', () => {
  assert.equal(resolveResource('u123/file.pdf', 'file'), `${STORAGE_BASE}/u123/file.pdf`);
  // 前导斜杠要去掉，别拼出双斜杠
  assert.equal(resolveResource('/u123/file.pdf', 'file'), `${STORAGE_BASE}/u123/file.pdf`);
});

test('UUID 内部空白/%20 容错（上游 81ae3c5），老键不动', () => {
  assert.equal(resolveResource(`${UUID.slice(0, 8)} ${UUID.slice(8)}`, 'image'), `${RESOURCE_BASE}/images/${UUID}`);
  assert.equal(resolveResource(UUID.replace('-', '-%20'), 'file'), `${RESOURCE_BASE}/files/${UUID}`);
  // 老键里的空格不是 UUID，原样保留（不参与清洗）
  assert.equal(resolveResource('u123/my file.pdf', 'file'), `${STORAGE_BASE}/u123/my file.pdf`);
});

test('空值返回空串', () => {
  assert.equal(resolveResource(''), '');
  assert.equal(resolveResource('   '), '');
});

test('descBool 认 true/1/yes 与 false/0/no', () => {
  assert.equal(descBool({ spoiler: 'true' }, 'spoiler'), true);
  assert.equal(descBool({ spoiler: '1' }, 'spoiler'), true);
  assert.equal(descBool({ spoiler: 'YES' }, 'spoiler'), true);
  assert.equal(descBool({ spoiler: 'false' }, 'spoiler', true), false);
  assert.equal(descBool({ spoiler: '0' }, 'spoiler', true), false);
  assert.equal(descBool({ spoiler: 'no' }, 'spoiler', true), false);
  // 缺省/空值走 fallback，认不出的写法也走 fallback
  assert.equal(descBool(undefined, 'spoiler'), false);
  assert.equal(descBool({}, 'spoiler', true), true);
  assert.equal(descBool({ spoiler: '' }, 'spoiler', true), true);
  assert.equal(descBool({ spoiler: 'maybe' }, 'spoiler', true), true);
});

test('贴纸编号归一成 stampNNNN', () => {
  assert.equal(stampSource('0042'), `${STICKER_DIR}/stamp0042.png`);
  assert.equal(stampSource('42'), `${STICKER_DIR}/stamp42.png`);
  assert.equal(stampSource('stamp0042'), `${STICKER_DIR}/stamp0042.png`);
  assert.equal(stampSource('stamp_0042'), `${STICKER_DIR}/stamp0042.png`);
  assert.equal(stampSource('STAMP-0042'), `${STICKER_DIR}/stamp0042.png`);
});

test('非数字编码原样拼（老库里的 category_label）', () => {
  assert.equal(stampSource('airi_wave'), `${STICKER_DIR}/airi_wave.png`);
  assert.equal(stampSource(''), '');
});
