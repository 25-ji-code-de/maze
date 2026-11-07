/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applySugar } from '../src/sekai/sugar.ts';
import { tokenize } from '../src/sekai/tokenize.ts';

test('||剧透|| 转成 Format(spoiler=true)', () => {
  const out = applySugar('前 ||秘密|| 后');
  assert.ok(out.includes('<$SEKAI:Format:spoiler=true:秘密>'), out);
  assert.ok(out.startsWith('前 '));
  assert.ok(out.endsWith(' 后'));
});

test('[stamp0042] 转成 Stamp，编号写法都归一', () => {
  assert.ok(applySugar('[stamp0042]').includes('<$SEKAI:Stamp::stamp0042>'));
  assert.ok(applySugar('[stamp_0042]').includes('<$SEKAI:Stamp::stamp0042>'));
  assert.ok(applySugar('[STAMP-0042]').includes('<$SEKAI:Stamp::stamp0042>'));
});

test('Markdown 一律不碰（责任表 §6.2）', () => {
  for (const text of ['**粗**', '*斜*', '~~删~~', '`码`', '> 引用', 'https://example.com', '```ts\nx\n```']) {
    assert.equal(applySugar(text), text, `不该改动：${text}`);
  }
});

test('转换结果能被自己的分词器读懂', () => {
  const tokens = tokenize(applySugar('A ||秘密|| B [stamp0001]'));
  const sekai = tokens.filter((t) => t.type === 'sekai');
  assert.equal(sekai.length, 2);
  assert.deepEqual(sekai.map((t) => (t.type === 'sekai' ? t.sekaiType : '')), ['format', 'stamp']);
});

test('预算不够就保留原文，绝不让消息发不出去', () => {
  // 一个塞满的正文，再放一颗糖必然超预算
  const text = `${'x'.repeat(240)}||秘密||`;
  const out = applySugar(text, 256);
  assert.ok(out.length <= 256, `超了：${out.length}`);
  assert.ok(out.includes('||秘密||'), '应当原样保留');
});

test('预算够就照转，且总长不超标', () => {
  const out = applySugar('||a||', 256);
  assert.ok(out.includes('<$SEKAI:Format:spoiler=true:a>'));
  assert.ok(out.length <= 256);
});

test('多处糖按出现顺序逐个处理', () => {
  const out = applySugar('||一||中间||二||');
  const matches = out.match(/<\$SEKAI:Format:spoiler=true:/g) ?? [];
  assert.equal(matches.length, 2);
  assert.ok(out.includes('中间'));
});

test('空串与纯文字原样返回', () => {
  assert.equal(applySugar(''), '');
  assert.equal(applySugar('普通文字'), '普通文字');
});
