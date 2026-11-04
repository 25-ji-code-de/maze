/*
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isMentioned } from '../src/sekai/mention.ts';

const ME = 'LimeadeYin';

test('纯文本 @（网页端自动补全的产物）', () => {
  assert.equal(isMentioned('@LimeadeYin 在吗', ME), true);
  assert.equal(isMentioned('在吗 @limeadeyin', ME), true, '英文昵称不分大小写');
  assert.equal(isMentioned('@Limead 在吗', ME), false);
  assert.equal(isMentioned('没有提到任何人', ME), false);
});

test('中文昵称与无空格写法', () => {
  assert.equal(isMentioned('@汤川唯你看到了吗', '汤川唯'), true);
  assert.equal(isMentioned('@汤川 你看到了吗', '汤川唯'), false);
});

test('Mention token', () => {
  assert.equal(isMentioned('<$SEKAI:Mention:type=user:LimeadeYin>', ME), true);
  assert.equal(isMentioned('<$SEKAI:Mention:type=user;display=LimeadeYin:x>', ME), true);
  assert.equal(isMentioned('<$SEKAI:Mention:type=user:SomeoneElse>', ME), false);
});

test('@everyone 也算被叫到，@AI 不算', () => {
  assert.equal(isMentioned('<$SEKAI:Mention:type=all:everyone>', ME), true);
  assert.equal(isMentioned('<$SEKAI:Mention:type=ai:nako>', ME), false);
});

test('token 的描述字段里的 @ 不算 @ 人', () => {
  const body = '<$SEKAI:Image:alt=@LimeadeYin:https://r2.example/a.png>';
  assert.equal(isMentioned(body, ME), false);
});

test('token 之外的文字仍会被检查', () => {
  const body = '<$SEKAI:Stamp::s1> @LimeadeYin';
  assert.equal(isMentioned(body, ME), true);
});

test('空昵称或空正文一律 false', () => {
  assert.equal(isMentioned('@LimeadeYin', ''), false);
  assert.equal(isMentioned('', ME), false);
});
