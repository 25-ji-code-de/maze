/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMarkdown } from '../src/sekai/markdown.ts';

const types = (blocks: ReturnType<typeof parseMarkdown>) => blocks.map((block) => block.type);

test('粗体 / 斜体 / 删除线 / 行内码', () => {
  const blocks = parseMarkdown('**粗** *斜* ~~删~~ `码`');
  assert.deepEqual(types(blocks), ['bold', 'text', 'italic', 'text', 'strike', 'text', 'code']);
});

test('行内码里不再解析其它标记（优先级来自上游「先处理 code」）', () => {
  const blocks = parseMarkdown('`**不是粗体**`');
  assert.deepEqual(types(blocks), ['code']);
  assert.equal(blocks[0].type === 'code' && blocks[0].value, '**不是粗体**');
});

test('剧透是 ||…||', () => {
  const blocks = parseMarkdown('前 ||秘密|| 后');
  assert.deepEqual(types(blocks), ['text', 'spoiler', 'text']);
});

test('裸 URL 自动链接，带空格的句子只取到空白为止', () => {
  const blocks = parseMarkdown('看 https://example.com/a?b=1 这里');
  assert.deepEqual(types(blocks), ['text', 'link', 'text']);
  assert.equal(blocks[1].type === 'link' && blocks[1].value, 'https://example.com/a?b=1');
});

test('紧贴字母的 http 不当链接（词内出现不算）', () => {
  const blocks = parseMarkdown('x https://a.b/c');
  assert.deepEqual(types(blocks), ['text', 'link']);
  const glued = parseMarkdown('xthttps://a.b/c');
  assert.deepEqual(types(glued), ['text']);
});

test('引用块按行判定', () => {
  const blocks = parseMarkdown('> 引用一行\n正文');
  assert.deepEqual(types(blocks), ['quote', 'break', 'text']);
  const quote = blocks[0];
  assert.equal(quote.type === 'quote' && quote.children[0].type, 'text');
});

test('行间换行变成 break，引用块后面不补 break', () => {
  const blocks = parseMarkdown('第一行\n第二行');
  assert.deepEqual(types(blocks), ['text', 'break', 'text']);
  // 引用块后面留一个换行，否则引用会和正文粘在一起
  const quoted = parseMarkdown('> 引用\n正文');
  assert.deepEqual(types(quoted), ['quote', 'break', 'text']);
});

test('嵌套：粗体里可以有斜体', () => {
  const blocks = parseMarkdown('**粗 *斜* 粗**');
  const bold = blocks[0];
  assert.equal(bold.type, 'bold');
  assert.deepEqual(
    bold.type === 'bold' ? bold.children.map((node) => node.type) : [],
    ['text', 'italic', 'text'],
  );
});

test('没有闭合的标记按普通文字处理', () => {
  assert.deepEqual(types(parseMarkdown('**没闭合')), ['text']);
  assert.deepEqual(types(parseMarkdown('~~没闭合')), ['text']);
  assert.deepEqual(types(parseMarkdown('| 单个竖线 |')), ['text']);
});

test('空串与纯换行不崩', () => {
  assert.deepEqual(parseMarkdown(''), []);
  assert.deepEqual(types(parseMarkdown('\n\n')), ['break', 'break']);
});

test('中文标点紧邻 URL 也认，且不把收尾括号吃进链接', () => {
  const blocks = parseMarkdown('（https://a.b/c）');
  assert.deepEqual(types(blocks), ['text', 'link', 'text']);
  assert.equal(blocks[1].type === 'link' && blocks[1].value, 'https://a.b/c');
  // 句末英文标点同理
  const sentenced = parseMarkdown('见 https://a.b/c.');
  assert.equal(sentenced[1].type === 'link' && sentenced[1].value, 'https://a.b/c');
});

test('plainTextOf 把行内 AST 压回纯文本（遮剧透时按长度铺色块）', async () => {
  const { plainTextOf } = await import('../src/sekai/markdown.ts');
  // 粗体/剧透这些容器要透出里面的字，否则长度算不出来
  const nodes = parseMarkdown('**粗**||秘密||');
  assert.equal(plainTextOf(nodes), '粗秘密');
  const quoted = parseMarkdown('> 引用');
  assert.equal(plainTextOf(quoted), '引用');
});
