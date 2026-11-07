/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AI_PERSONAS, forwardBadge, parsePersonaMessage } from '../src/sekai/personas.ts';

test('认得出人设前缀并剥掉它', () => {
  assert.deepEqual(parsePersonaMessage('[Nako]你算错了'), { persona: 'Nako', text: '你算错了' });
  // 前缀后紧跟空白要去掉
  assert.deepEqual(parsePersonaMessage('[Nako]  你算错了'), { persona: 'Nako', text: '你算错了' });
  assert.deepEqual(parsePersonaMessage('[Miku]\n初音'), { persona: 'Miku', text: '初音' });
  assert.deepEqual(parsePersonaMessage('[汤川唯]在的'), { persona: '汤川唯', text: '在的' });
});

test('不在名单里的方括号不当代发', () => {
  assert.equal(parsePersonaMessage('[备注]这是普通文字'), null);
  assert.equal(parsePersonaMessage('[ick_一起加油吧]'), null);
  assert.equal(parsePersonaMessage('[]'), null);
  assert.equal(parsePersonaMessage('[Nako'), null);
  assert.equal(parsePersonaMessage('前面有字[Nako]后'), null);
  assert.equal(parsePersonaMessage(''), null);
});

test('名单与上游一致', () => {
  assert.deepEqual([...AI_PERSONAS], ['Nako', 'Asagi', 'Miku', '汤川唯']);
});

test('转发标记的文案与上游一致（是「转发」不是「代发」）', () => {
  assert.equal(forwardBadge('47177171806'), '由 47177171806 转发');
});
