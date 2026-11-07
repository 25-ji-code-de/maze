/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupTokens, singleStampIndex } from '../src/sekai/group.ts';
import { imageBox, stickerSize } from '../src/sekai/layout.ts';
import { tokenize } from '../src/sekai/tokenize.ts';

test('行内 token 攒成一段，块级独占一段', () => {
  const tokens = tokenize('你好 <$SEKAI:image::https://a/b.png> 再见');
  const groups = groupTokens(tokens);
  assert.deepEqual(
    groups.map((group) => (group.kind === 'inline' ? 'inline' : 'block')),
    ['inline', 'block', 'inline'],
  );
  assert.equal(groups[1].kind === 'block' && groups[1].token.sekaiType, 'image');
});

test('连续块级元素各自成段，中间不产生空的行内段', () => {
  const tokens = tokenize('<$SEKAI:stamp::0042><$SEKAI:stamp::0043>');
  const groups = groupTokens(tokens);
  assert.deepEqual(
    groups.map((group) => (group.kind === 'inline' ? 'inline' : 'block')),
    ['block', 'block'],
  );
});

test('纯文字消息只有一段行内', () => {
  const groups = groupTokens(tokenize('就一句话'));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'inline');
});

test('mention / format / code(v1) 的块级归属', () => {
  // mention 是行内，code 是块级
  const groups = groupTokens(tokenize('<$SEKAI:mention:type=user:a> <$SEKAI:code:lang=ts:x>'));
  assert.deepEqual(
    groups.map((group) => (group.kind === 'inline' ? 'inline' : 'block')),
    ['inline', 'block'],
  );
});

test('整条消息只有一个贴纸才算单贴纸', () => {
  assert.notEqual(singleStampIndex(tokenize('<$SEKAI:stamp::0042>')), null);
  // 前后空白不影响判定
  assert.notEqual(singleStampIndex(tokenize('  <$SEKAI:stamp::0042>\n')), null);
  // 有别的文字就不是
  assert.equal(singleStampIndex(tokenize('看这个 <$SEKAI:stamp::0042>')), null);
  // 两个贴纸也不是
  assert.equal(singleStampIndex(tokenize('<$SEKAI:stamp::0042><$SEKAI:stamp::0043>')), null);
  // 纯文字
  assert.equal(singleStampIndex(tokenize('你好')), null);
});

test('图片盒子按上游的 400/200 两档与 400 高度上限算', () => {
  // 小图：宽度不超过 200
  const small = imageBox(120, 80);
  assert.deepEqual(small, { width: 120, height: 80, large: false });

  // 大图：宽度封顶 400，高度按比例
  const large = imageBox(1200, 600);
  assert.equal(large?.large, true);
  assert.equal(large?.width, 400);
  assert.equal(large?.height, 200);

  // 竖图：高度封顶 400，宽度反推
  const tall = imageBox(800, 2000);
  assert.equal(tall?.height, 400);
  assert.equal(tall?.width, 160);

  // 非法/缺失值不做预留
  assert.equal(imageBox(undefined, undefined), null);
  assert.equal(imageBox(0, 100), null);
  assert.equal(imageBox('abc', 'def'), null);
});

test('贴纸尺寸取手机那一档', () => {
  assert.equal(stickerSize(400, true), 80);
  assert.equal(stickerSize(800, true), 120);
  assert.equal(stickerSize(400, false), 48);
  assert.equal(stickerSize(800, false), 60);
});
