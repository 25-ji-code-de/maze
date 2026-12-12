/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 时间戳全部用本地时间构造，避免测试结果依赖运行机器所在时区。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatListTime, formatMessageTime } from '../src/ui/timestamp.ts';

const at = (y: number, mo: number, d: number, h: number, mi: number, s = 0) =>
  new Date(y, mo - 1, d, h, mi, s).getTime();

const NOW = at(2026, 11, 7, 18, 30); // 周六

test('今天：只显示时分秒', () => {
  assert.equal(formatMessageTime(at(2026, 11, 7, 18, 19, 45), NOW), '18:19:45');
  assert.equal(formatMessageTime(at(2026, 11, 7, 0, 5, 0), NOW), '00:05:00（24:05:00）');
  assert.equal(formatMessageTime(at(2026, 11, 7, 5, 59, 59), NOW), '05:59:59（29:59:59）');
  // 6 点整开始不再补括号
  assert.equal(formatMessageTime(at(2026, 11, 7, 6, 0, 0), NOW), '06:00:00');
});

test('昨天 / 一周内 / 更早', () => {
  assert.equal(formatMessageTime(at(2026, 11, 6, 23, 15, 10), NOW), '昨天 23:15:10');
  // 11月7日是周六 ⇒ 11月4日是周三
  assert.equal(formatMessageTime(at(2026, 11, 4, 9, 0, 0), NOW), '周三 09:00:00');
  // 差 6 天仍在「一周内」：11月1日是周日
  assert.equal(formatMessageTime(at(2026, 11, 1, 9, 0, 0), NOW), '周日 09:00:00');
  // 差 7 天开始走日期
  assert.equal(formatMessageTime(at(2026, 10, 31, 9, 0, 0), NOW), '10月31日 09:00:00');
  assert.equal(formatMessageTime(at(2026, 10, 5, 7, 30, 0), NOW), '10月5日 07:30:00');
});

test('25 时制的括号不改变日标签', () => {
  // 凌晨 1:05 属于「今天」，括号里写 25:05
  assert.equal(formatMessageTime(at(2026, 11, 7, 1, 5, 0), NOW), '01:05:00（25:05:00）');
  // 昨天的凌晨同理，不会出现「昨天 25:05」这种把日标签塞进括号的写法
  assert.equal(formatMessageTime(at(2026, 11, 6, 1, 5, 0), NOW), '昨天 01:05:00（25:05:00）');
});

test('非法输入返回空串，不抛错', () => {
  assert.equal(formatMessageTime(0, NOW), '');
  assert.equal(formatMessageTime(Number.NaN, NOW), '');
  assert.equal(formatMessageTime(-1, NOW) === '', false); // 负数是个合法时间点，正常渲染
});

test('formatListTime：今天只给 HH:mm，其它给 M/D', () => {
  assert.equal(formatListTime(at(2026, 11, 7, 9, 5), NOW), '09:05');
  assert.equal(formatListTime(at(2026, 11, 7, 0, 5), NOW), '00:05');
  assert.equal(formatListTime(at(2026, 11, 6, 23, 15), NOW), '11/6');
  assert.equal(formatListTime(at(2025, 12, 31, 23, 59), NOW), '12/31');
  assert.equal(formatListTime(0, NOW), '');
  assert.equal(formatListTime(Number.NaN, NOW), '');
});
