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

test('中文昵称与上游一致的词边界', () => {
  // 上游 containsText 的 negative lookahead：@昵称 后面紧跟字母/汉字/数字不算叫人，
  // 避免 @汤川 命中 @汤川唯 这类前缀误判。中文无空格紧贴写法因此不算（与上游一致）。
  assert.equal(isMentioned('@汤川唯，你看到了吗', '汤川唯'), true);
  assert.equal(isMentioned('@汤川唯你看到了吗', '汤川唯'), false);
  assert.equal(isMentioned('@汤川 你看到了吗', '汤川唯'), false);
});

test('邮箱/代码/URL 里的 @ 不算叫人', () => {
  assert.equal(isMentioned('发我邮箱 a@LimeadeYin.example', ME), false, '@ 前不是边界');
  assert.equal(isMentioned('`@LimeadeYin` 是代码', ME), false, '行内代码');
  assert.equal(isMentioned('```\n@LimeadeYin\n``` 是示例', ME), false, '代码块');
  assert.equal(isMentioned('看 https://x.example/@LimeadeYin', ME), false, 'URL 路径');
  assert.equal(isMentioned('（@LimeadeYin）在吗', ME), true, '标点括号算边界');
});

test('@everyone 的纯文本形态也算', () => {
  assert.equal(isMentioned('@everyone 开会了', ME), true);
  assert.equal(isMentioned('hey everyone 不算', ME), false, '没有 @ 不算');
});

test('Mention token', () => {
  assert.equal(isMentioned('<$SEKAI:Mention:type=user:LimeadeYin>', ME), true);
  assert.equal(isMentioned('<$SEKAI:Mention:type=user;display=LimeadeYin:x>', ME), true);
  assert.equal(isMentioned('<$SEKAI:Mention:type=user:SomeoneElse>', ME), false);
});

test('Mention token 按自己的 id 匹配（直连模式），名字只做兜底', () => {
  const MY_ID = 'guest:0d3c8bc1-1234';
  assert.equal(isMentioned(`<$SEKAI:Mention:type=user;display=改名了:${MY_ID}>`, 'LimeadeYin', MY_ID), true, 'id 优先于 display');
  assert.equal(isMentioned('<$SEKAI:Mention:type=user;display=LimeadeYin:guest:other>', 'LimeadeYin', MY_ID), false, 'id 不同不叫');
  // 中继模式没有自己的 id：退回 display/payload 与昵称比对
  assert.equal(isMentioned('<$SEKAI:Mention:type=user;display=LimeadeYin:guest:other>', 'LimeadeYin'), true);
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
