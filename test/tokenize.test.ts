/*
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * tokenize.ts 是网页端 sekai-renderer.js 的移植。这里做两类验证：
 *
 *   1. 规范化用例（Type 校验、畸形回退）—— 与主仓 test/sekai-v2-parity.test.mjs 同源；
 *   2. 差分测试 —— 把原版 sekai-renderer.js 用 shim 跑起来，逐条对比分词结果。
 *      只要有任何一个 token 字段不一致就失败，防止"移植时手滑"。
 */

import assert from 'node:assert/strict';
import { test, describe, before } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize, toPlainText } from '../src/sekai/tokenize.ts';

const here = dirname(fileURLToPath(import.meta.url));
const upstreamRoot = join(here, '..', '..', 'nightcord');
const originalPath = join(upstreamRoot, 'sekai-renderer.js');

let OriginalRenderer: any;

before(() => {
  // 上游 fd37318 把渲染器拆成了 js/renderer/*：SekaiParser 和 V2_TYPE_SOURCE
  // 搬进了 parser.js，按 index.html 的加载顺序拼进来才能跑。
  // 三个文件都是 dual-mode（浏览器全局 + module.exports）；Function 体里把
  // module/require 遮蔽掉，让 typeof 守卫走浏览器分支，各自挂 window。
  const src = [
    join(upstreamRoot, 'js', 'renderer', 'resources.js'),
    join(upstreamRoot, 'js', 'renderer', 'parser.js'),
    originalPath,
  ]
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n;\n');
  const shim = {
    window: {},
    document: { createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }) },
    TextDecoder,
    TextEncoder,
    atob: (value: string) => Buffer.from(value, 'base64').toString('binary'),
    btoa: (value: string) => Buffer.from(value, 'binary').toString('base64'),
    console,
  };
  const factory = new Function(
    'window',
    'document',
    'TextDecoder',
    'TextEncoder',
    'atob',
    'btoa',
    'console',
    'var module = undefined, require = undefined;\n' + `${src}\nreturn window.SekaiRenderer;`,
  );
  OriginalRenderer = factory(
    shim.window,
    shim.document,
    shim.TextDecoder,
    shim.TextEncoder,
    shim.atob,
    shim.btoa,
    shim.console,
  );
  assert.ok(OriginalRenderer, '主仓 sekai-renderer.js 没能加载，检查路径');
});

const CORPUS = [
  'plain text with 中文 and emoji 🎧',
  'hi <$SEKAI:Stamp::stamp0042> and <$SEKAI:123:x>',
  '<$SEKAI:Format:enc=base64:aGk=>',
  '<$SEKAI:Format:enc=base64:5L2g5aW9>',
  '<$SEKAI:Image:w=400;h=300;alt=%E5%9B%BE:https://r2.nightcord.de5.net/images/x.png>',
  '<$SEKAI:Format::>',
  '<$SEKAI:Code:lang=js>\nconst a = 1;\n<&SEKAI>',
  '<$SEKAI:Code:lang=js>\nbody\n',
  '<$SEKAI:Reply::1700000000000>',
  '<$SEKAI:Mention:type=ai:ko>',
  '<$SEKAI:X-Vendor:a=b:c>',
  '  <$SEKAI:X-Vendor:a=b:c>  ',
  '<$SEKAI::>',
  '<$SEKAI:-Bad:x>',
  '<$SEKAI:Stamp>',
  '<$SEKAI:1Bad::payload>',
  '<$SEKAI:a b::payload>',
  '[img:https://example.com/a.png]',
  '[file:https://example.com/a.zip|a.zip|1 MB]',
  'a [stamp0458] b [re:123456] c',
  'text <$SEKAI:Reply::1700000000000> more [color:red]inside[/color]',
  'nested <$SEKAI:Format::**bold**[stamp0001]> tail',
  '<$SEKAI:Files:mime=audio/mpeg:https://r2.example/a.mp3>',
  'empty <> and >> and <$SEKAI:',
];

describe('与网页端分词结果逐 token 一致', () => {
  for (const input of CORPUS) {
    test(JSON.stringify(input.slice(0, 48)), () => {
      const original = new OriginalRenderer({ useDOMPurify: false });
      assert.deepStrictEqual(tokenize(input), original.tokenize(input));
    });
  }
});

describe('Type 形状校验', () => {
  test('合法 Type 通过，非法 Type 整体回退成文本', () => {
    const CASES: [string, boolean][] = [
      ['<$SEKAI:Stamp::stamp0042>', true],
      ['<$SEKAI:Format:enc=base64:aGk=>', true],
      ['<$SEKAI:X-Vendor:a=b:c>', true],
      ['<$SEKAI:123:x>', false],
      ['<$SEKAI::>', false],
      ['<$SEKAI:-Bad:x>', false],
      ['<$SEKAI:Stamp>', false],
      ['<$SEKAI:1Bad::payload>', false],
      ['<$SEKAI:_x::payload>', false],
      ['<$SEKAI:9::payload>', false],
    ];
    for (const [input, isToken] of CASES) {
      const tokens = tokenize(input);
      const hasSekai = tokens.some((token) => token.type === 'sekai');
      assert.equal(hasSekai, isToken, input);
    }
  });
});

describe('token 数量上限', () => {
  test('超过 50 个 token 的余量按原样文本保留', () => {
    const input = Array.from({ length: 60 }, () => '<$SEKAI:Stamp::s1>').join(' ');
    const tokens = tokenize(input);
    const sekai = tokens.filter((token) => token.type === 'sekai');
    assert.equal(sekai.length, 50);
    const tail = tokens.at(-1);
    assert.ok(tail);
    assert.equal(tail.type, 'text');
    assert.ok(tail.type === 'text' && tail.content.includes('<$SEKAI:Stamp::s1>'));
  });
});

describe('通知用的纯文本摘要', () => {
  test('媒体类 token 降级为占位符，文字保留', () => {
    assert.equal(toPlainText('hi <$SEKAI:Image::https://x/a.png>'), 'hi [图片]');
    assert.equal(toPlainText('<$SEKAI:Stamp::s1>ok'), '[贴纸]ok');
    assert.equal(toPlainText('a [file:https://x/a.zip|a.zip] b'), 'a [文件] b');
    assert.equal(toPlainText('<$SEKAI:Reply::1700000000000>hello'), 'hello');
    assert.equal(toPlainText('<$SEKAI:Format::hello>'), 'hello');
  });

  test('过长正文被截断', () => {
    const plain = toPlainText('x'.repeat(300), 20);
    assert.equal(plain.length, 20);
    assert.ok(plain.endsWith('…'));
  });
});
