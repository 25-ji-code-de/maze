/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 消息时间戳。规则照抄上游 ui-manager.js 的 formatDate，包括那条
 * **25 时制**的品牌设定：0–6 点的消息在括号里补一个 24+ 的读数。
 *
 *   今天 18:19:45
 *   今天 01:05:00（25:05:00）      ← Nightcord 的「25:00」，一天从 6 点才算翻页
 *   昨天 23:15:10
 *   周三 09:00:00
 *   11月5日 07:30:00
 *
 * 一处有意偏离：上游用 `toLocaleTimeString()`，所以中文环境可能显示成
 * 「下午6:19:45」，再拼上括号就成了「上午1:05:00（25:05:00）」——自相矛盾。
 * 这里固定 24 小时制，与上游文档里的示例（"14:23:05"）一致。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * 列表右侧的短时间（上游 dm 列表的 listTime）：今天 `HH:mm`，其它 `M/D`。
 * 与消息时戳的规则不同——列表里不需要秒，也不补 25 时制括号。
 */
export function formatListTime(timestamp: number, now = Date.now()): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';

  const today = new Date(now);
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/**
 * @param timestamp 消息时间（毫秒）
 * @param now       当前时间，默认取系统时间；测试时注入固定值
 */
export function formatMessageTime(timestamp: number, now = Date.now()): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';

  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';

  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  let time = `${hh}:${mm}:${ss}`;

  // 0–6 点补 25 时制读数；括号里不写日期词，日期一律由主时钟的日标签决定
  if (date.getHours() < 6) {
    time += `（${date.getHours() + 24}:${mm}:${ss}）`;
  }

  const today = new Date(now);
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startThatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.floor((startToday - startThatDay) / DAY_MS);

  if (diffDays === 0) return time;
  if (diffDays === 1) return `昨天 ${time}`;
  if (diffDays > 1 && diffDays < 7) return `${WEEKDAYS[date.getDay()]} ${time}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}
