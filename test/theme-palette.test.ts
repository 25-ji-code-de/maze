/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 只测 theme（不 import config——那边会拖 expo-sqlite，node 测不了）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PALETTES, color, rgb, setPalette, themeStore } from '../src/ui/theme.ts';

const REQUIRED = [
  'canvas',
  'surface',
  'surfaceRaised',
  'surfaceSunken',
  'surfaceHover',
  'surfaceCard',
  'surfaceCardLive',
  'accent',
  'accentHover',
  'accentDeep',
  'accentFill',
  'line',
  'divider',
  'fg',
  'fgMuted',
  'fgSubtle',
] as const;

test('三套配色键齐全且为 RGB 三元组', () => {
  assert.deepEqual(Object.keys(PALETTES).sort(), ['gray-purple', 'indigo', 'plum-orchid']);
  for (const [id, tokens] of Object.entries(PALETTES)) {
    for (const key of REQUIRED) {
      const token = tokens[key];
      assert.ok(token, `${id} 缺 ${key}`);
      assert.equal(token.length, 3, `${id}.${key} 应为 RGB 三元组`);
    }
  }
});

test('灰紫默认与 world-night 一致', () => {
  assert.deepEqual(PALETTES['gray-purple'].canvas, [80, 71, 106]);
  assert.deepEqual(PALETTES['gray-purple'].accent, [167, 139, 250]);
});

test('setPalette 切换 color 并 bump version；同 id 不重复 bump', () => {
  // 回到默认，保证用例间干净
  setPalette('gray-purple');
  const before = themeStore.getState().version;

  setPalette('indigo');
  assert.equal(themeStore.getState().palette, 'indigo');
  assert.ok(themeStore.getState().version > before);
  assert.deepEqual(color.canvas, PALETTES.indigo.canvas);
  assert.equal(rgb(color.canvas), rgb(PALETTES.indigo.canvas!));

  const same = themeStore.getState().version;
  setPalette('indigo');
  assert.equal(themeStore.getState().version, same);

  setPalette('plum-orchid');
  assert.deepEqual(color.canvas, PALETTES['plum-orchid'].canvas);

  setPalette('gray-purple');
  assert.deepEqual(color.canvas, PALETTES['gray-purple'].canvas);
});

test('非法 palette id 被忽略', () => {
  setPalette('gray-purple');
  const before = themeStore.getState().palette;
  const version = themeStore.getState().version;
  setPalette('nope' as never);
  assert.equal(themeStore.getState().palette, before);
  assert.equal(themeStore.getState().version, version);
});
