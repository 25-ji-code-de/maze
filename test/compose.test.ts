/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 发送端生成的 token 必须能被自己的分词器原样吃回来 —— 这是这对测试的主要目的，
 * 所以每条都用 tokenize() 回读校验，而不是只比字符串。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MESSAGE_MAX_LENGTH } from '../src/limits.ts';
import {
  buildMultiLineToken,
  buildSingleLineToken,
  codeToken,
  encodeBase64Utf8,
  encodeDescValue,
  formatToken,
  mentionToken,
  needsBase64,
  replyToken,
  stampToken,
} from '../src/sekai/compose.ts';
import { tokenize } from '../src/sekai/tokenize.ts';

const onlyToken = (text: string) => {
  const tokens = tokenize(text);
  assert.equal(tokens.length, 1, `应当只有一个 token，实际 ${JSON.stringify(tokens)}`);
  const token = tokens[0];
  assert.equal(token.type, 'sekai');
  return token as Extract<typeof token, { type: 'sekai' }>;
};

test('描述值按 §3.4 编码', () => {
  assert.equal(encodeDescValue('a;b=c:d<e>f%g h'), 'a%3Bb%3Dc%3Ad%3Ce%3Ef%25g%20h');
  // 中文与常见符号不编码，省预算
  assert.equal(encodeDescValue('报告.pdf'), '报告.pdf');
});

test('base64 编码与分词器的解码互逆', () => {
  const samples = ['Hello World', '中文混排 test', 'emoji 😀 也要对', 'a\nb\r\nc'];
  for (const sample of samples) {
    const token = onlyToken(buildSingleLineToken('Format', [{ key: 'enc', value: 'base64', encode: false }], encodeBase64Utf8(sample)));
    assert.equal(token.payload, sample, `往返失败：${sample}`);
  }
});

test('需要 base64 的判定', () => {
  assert.equal(needsBase64('普通文字'), false);
  assert.equal(needsBase64('带 > 的文字'), true);
  assert.equal(needsBase64('嵌套 <$SEKAI:Stamp::1>'), true);
  assert.equal(needsBase64('a\n<&SEKAI>\nb', true), true);
  assert.equal(needsBase64('a\nb', true), false);
});

test('Format：剧透/颜色/truecolor 都带上，且能回读', () => {
  const token = onlyToken(formatToken('秘密', { spoiler: true, color: '#ff5500', preserve: true }));
  assert.equal(token.sekaiType, 'format');
  assert.equal(token.payload, '秘密');
  assert.equal(token.desc.spoiler, 'true');
  assert.equal(token.desc.color, 'ff5500');   // # 要去掉（§4.1）
  assert.equal(token.desc.preserve, 'true');
});

test('Format：正文含 > 时自动转 base64，回读仍是原文', () => {
  const text = 'a > b 就是大于';
  const raw = formatToken(text, { spoiler: true });
  assert.ok(raw.includes('enc=base64'), raw);
  assert.equal(onlyToken(raw).payload, text);
});

test('Code：多行形态带 lang/name/lines/collapse', () => {
  const code = 'const a = 1;\nconst b = 2;';
  const token = onlyToken(codeToken(code, { lang: 'ts', name: 'a.ts', lines: '2', collapse: true }));
  assert.equal(token.sekaiType, 'code');
  assert.equal(token.payload, code);
  assert.equal(token.desc.lang, 'ts');
  assert.equal(token.desc.name, 'a.ts');
  assert.equal(token.desc.lines, '2');
  assert.equal(token.desc.collapse, 'true');
});

test('Mention / Reply / Stamp 的最简形态', () => {
  const mention = onlyToken(mentionToken('ai', 'Nako'));
  assert.equal(mention.sekaiType, 'mention');
  assert.equal(mention.desc.type, 'ai');
  assert.equal(mention.payload, 'Nako');

  const everyone = onlyToken(mentionToken('all', 'everyone'));
  assert.equal(everyone.desc.type, 'all');

  const reply = onlyToken(replyToken(1719849600000));
  assert.equal(reply.sekaiType, 'reply');
  assert.equal(reply.payload, '1719849600000');

  const stamp = onlyToken(stampToken('stamp0042'));
  assert.equal(stamp.sekaiType, 'stamp');
  assert.equal(stamp.payload, 'stamp0042');

  const custom = onlyToken(stampToken('uuid-1', true));
  assert.equal(custom.desc.custom, 'true');
});

test('不超过 256 字符：描述按优先级挤，正文太长就裁描述', () => {
  const long = 'x'.repeat(200);
  const token = formatToken(long, { spoiler: true, color: 'ff5500', preserve: true });
  assert.ok(token.length <= MESSAGE_MAX_LENGTH, `超了：${token.length}`);

  // 极其离谱的正文：仍然要产出一个合法外壳，且不超长
  const huge = 'y'.repeat(400);
  const shell = buildSingleLineToken('Format', [{ key: 'spoiler', value: 'true', encode: false }], huge);
  assert.ok(shell.length <= MESSAGE_MAX_LENGTH);
  assert.ok(shell.startsWith('<$SEKAI:Format:'));
});

test('多行形态总长也受 256 约束', () => {
  const token = codeToken('z'.repeat(500), { lang: 'ts', name: 'long.ts' });
  assert.ok(token.length <= MESSAGE_MAX_LENGTH, `超了：${token.length}`);
  assert.ok(token.endsWith('<&SEKAI>'));
  // 裁剪之后仍然是可解析的 token
  assert.equal(onlyToken(token).sekaiType, 'code');
});

test('数字类字段塞不下就整条丢，不做半截截断', () => {
  // 先塞一个很长的可编码字段把预算吃掉，再塞一个固定字段
  const token = buildSingleLineToken(
    'Files',
    [
      { key: 'name', value: 'n'.repeat(230) },
      { key: 'size', value: '2048', encode: false },
    ],
    'uuid',
  );
  assert.ok(token.length <= MESSAGE_MAX_LENGTH);
  const parsed = onlyToken(token);
  // size 要么完整存在、要么完全不存在，绝不会出现 '20' 这种半截值
  assert.ok(!('size' in parsed.desc) || parsed.desc.size === '2048');
});
