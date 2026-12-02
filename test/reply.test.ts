/*
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { extractPlainTextForReply, replyPreview } from '../src/sekai/reply.ts';

test('引用文字提取与 nightcord 上游一致', () => {
  const context = vm.createContext({
    window: {}, TextDecoder, atob, console: { warn() {} },
  });
  // 上游 fd37318 拆模块：SekaiParser/V2_TYPE_SOURCE 搬进 js/renderer/，
  // ReplyView 搬进 js/ui/，renderReplyV2 挪到 js/renderer/cards.js 的
  // SekaiCardRenderer（且 this 形状改为 this.renderer.lookupReply）。
  // 按 index.html 顺序先加载依赖再加载主文件。
  for (const file of [
    'js/renderer/resources.js',
    'js/renderer/parser.js',
    'js/renderer/cards.js',
    'sekai-renderer.js',
    'js/ui/replies.js',
  ]) {
    vm.runInContext(readFileSync(new URL(`../../nightcord/${file}`, import.meta.url), 'utf8'), context);
  }
  const OriginalUI = vm.runInContext(
    readFileSync(new URL('../../nightcord/ui-manager.js', import.meta.url), 'utf8') + '\nUIManager;',
    context,
  );
  const original = Object.create(OriginalUI.prototype);
  original.sekaiRenderer = context.window.SekaiRenderer.prototype;
  const corpus = [
    '',
    '普通文字 🎧',
    '**粗体** *斜体* ~~删除~~ ||剧透|| `代码`',
    '> 引用\n正文',
    '<$SEKAI:Reply::1700000000000> [re:1699999999999|旧预览] hello',
    'hello <$SEKAI:Reply::1700000000000> world',
    '<$SEKAI:Format:color=ff5500:**文字**>',
    '<$SEKAI:Format:enc=base64:5L2g5aW9>',
    '<$SEKAI:Format:enc=base64:8J+YgA==>',
    '<$SEKAI:Format:enc=base64:aGk>',
    '<$SEKAI:Format:enc=base64:%%%invalid%%%>',
    '<$SEKAI:Format:enc=base64:a=>',
    '<$SEKAI:Mention:type=user;display=Alice+Smith:guest:one>',
    '<$SEKAI:Mention:type=user;display=%E6%B1%A4%E5%B7%9D%E5%94%AF:sekai:one>',
    '<$SEKAI:Mention:type=user;display=%ZZ:guest:one>',
    '<$SEKAI:Mention:type=all:>',
    '<$SEKAI:Mention:type=ai:Nako>',
    '<$SEKAI:Image::https://x/a.png><$SEKAI:Stamp::stamp0042>',
    '<$SEKAI:Code:lang=js>\nconst a = 1;\n<&SEKAI>\n后文',
    '[color:red|红色] [truecolor:ffffff|白色]',
    '[img:https://x/a.png|图片说明] [link:https://x|标题]',
    '[stamp0042] [stamp:0042] [file:https://x/a.zip|a.zip] [code:js|hello]',
    '<$SEKAI:X-Vendor:a=b:c> <$SEKAI:123:x> <$SEKAI:Stamp> <$SEKAI::>',
    ' first  second\tthird\nnext ',
    '字'.repeat(50),
    '字'.repeat(51),
    '字'.repeat(49) + '\n最后',
  ];

  for (const body of corpus) {
    assert.equal(extractPlainTextForReply(body), original.extractPlainTextForReply(body), body);
    original.messageMeta = new Map([[1700000000000, { user: 'Alice', text: body }]]);
    // renderReplyV2 现在住在 SekaiCardRenderer 上，依赖 this.renderer.lookupReply
    const CardRenderer = vm.runInContext('SekaiCardRenderer', context);
    const expected = CardRenderer.prototype.renderReplyV2.call({
      renderer: { lookupReply: (ts: number) => original.lookupReplyMeta(ts) },
      renderReply: (_ts: string, preview: string) => preview,
    }, '1700000000000');
    assert.equal(replyPreview({ sender: 'Alice', body }), expected, body);
  }
});

test('引用与待回复预览保留可读文字，不显示协议标记', () => {
  assert.equal(replyPreview({
    sender: 'Alice',
    body: '<$SEKAI:Reply::1700000000000> <$SEKAI:Format:enc=base64:5L2g5aW9> **世界**',
  }), 'Alice: 你好 世界');
  assert.equal(replyPreview({
    sender: 'Alice', body: '<$SEKAI:Mention:type=user;display=Bob:guest:b> 请看',
  }), 'Alice: @Bob 请看');
});

test('正文超过 50 字符才加省略号，作者不占正文预算', () => {
  assert.equal(replyPreview({ sender: '作者', body: '字'.repeat(50) }), '作者: ' + '字'.repeat(50));
  assert.equal(replyPreview({ sender: '作者', body: '字'.repeat(51) }), '作者: ' + '字'.repeat(50) + '...');
});

test('纯媒体消息只显示作者，查不到消息时显示占位文字', () => {
  assert.equal(replyPreview({ sender: 'Alice', body: '<$SEKAI:Stamp::stamp0042>' }), 'Alice');
  assert.equal(replyPreview({ sender: '', body: '**hello**' }), 'hello');
  assert.equal(replyPreview({ sender: '', body: '' }), '回复消息');
  assert.equal(replyPreview(undefined), '回复消息');
});

test('AI 转发预览与正文一样显示人设名', () => {
  assert.equal(replyPreview({ sender: '转发者', body: '[Nako] **你好**' }), 'Nako: 你好');
  assert.equal(replyPreview({ sender: '转发者', body: '[备注] **你好**' }), '转发者: [备注] 你好');
});
