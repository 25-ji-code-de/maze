/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildIndex,
  categoryLabel,
  resolveBracket,
  searchStickers,
  stickerUrl,
} from '../src/sekai/stickers.ts';

// 取上游 autocomplete.json 的形状：分类 → { 中文名: 拼音 }
const RAW = {
  ick: { 好耶: 'haoye', 我们出发了: 'womenchufale' },
  emu: { 哇: 'wa' },
  text: { OK: 'OK' },
};

test('建索引：分类按展示顺序排，未知分类排最后', () => {
  const index = buildIndex(RAW);
  assert.deepEqual(index.categories, ['ick', 'emu', 'text']);
  assert.equal(index.all.length, 4);
  assert.equal(index.byCategory.get('ick')?.length, 2);
});

test('未知分类排在已知之后', () => {
  const index = buildIndex({ zzz: { x: 'x' }, ick: { 好耶: 'haoye' } });
  assert.deepEqual(index.categories, ['ick', 'zzz']);
});

test('贴纸 URL 与线上写法一致', () => {
  assert.equal(stickerUrl('ick', '好耶'), 'https://sticker.nightcord.de5.net/stickers/ick/%E5%A5%BD%E8%80%B6.png');
  const index = buildIndex(RAW);
  assert.equal(index.all[0].code, 'ick_好耶');
});

test('分类中文名', () => {
  assert.equal(categoryLabel('ick'), '星乃一歌');
  assert.equal(categoryLabel('unknown_cat'), 'unknown cat');
});

test('搜索：按分类收窄 + 中文/拼音模糊匹配', () => {
  const index = buildIndex(RAW);
  // 不带下划线只按「中文名 + 拼音」匹配，'ick' 不是任何一个名字的一部分
  assert.equal(searchStickers(index, 'ick').length, 0);
  assert.equal(searchStickers(index, 'ick_').length, 2);
  assert.equal(searchStickers(index, 'ick_好').length, 1);
  assert.equal(searchStickers(index, 'haoye').length, 1); // 拼音
  assert.equal(searchStickers(index, '哇').length, 1);
  assert.equal(searchStickers(index, '').length, 4); // 空查询给前 100
});

test('resolveBracket：带下划线走分类，且必须分类存在', () => {
  const index = buildIndex(RAW);
  const hit = resolveBracket('ick_我们出发了', index);
  assert.equal(hit?.category, 'ick');
  assert.equal(hit?.label, '我们出发了');
  // 分类不存在就别瞎猜
  assert.equal(resolveBracket('zzz_随便', index), null);
  // 分类对、名字不在索引里也给地址（上游也是直接拼）
  assert.equal(resolveBracket('ick_没这个贴纸', index)?.label, '没这个贴纸');
});

test('resolveBracket：不带下划线必须是已知中文名，否则当普通文字', () => {
  const index = buildIndex(RAW);
  assert.equal(resolveBracket('哇', index)?.category, 'emu');
  // 正文里的普通方括号不该被当成贴纸
  assert.equal(resolveBracket('备注', index), null);
  assert.equal(resolveBracket('', index), null);
});

test('空/畸形数据不炸', () => {
  assert.equal(buildIndex(null).all.length, 0);
  assert.equal(buildIndex({}).categories.length, 0);
  assert.equal(buildIndex({ ick: null }).all.length, 0);
});

test('无下划线的 [stampNNNN] 走扁平路径（上游就是这么取的）', () => {
  const index = buildIndex(RAW);
  const hit = resolveBracket('stamp0664', index);
  assert.equal(hit?.url, 'https://sticker.nightcord.de5.net/stickers/stamp0664.png');
  // 大小写/下划线写法都归一
  assert.equal(resolveBracket('STAMP_0064', index)?.url, 'https://sticker.nightcord.de5.net/stickers/stamp0064.png');
  // 其它无下划线名字仍然要求命中索引
  assert.equal(resolveBracket('随便什么', index), null);
});
