/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 发送时的「语法糖」：把人写得舒服的形式换成 SEKAI v2 token。
 *
 * 只转两类，因为只有它们是「零参数、写起来自然」的：
 *   `||剧透||`        → <$SEKAI:Format:spoiler=true:剧透>     （规范 §4.1 的建议）
 *   `[stamp0042]`     → <$SEKAI:Stamp::stamp0042>              （规范 §7.1 的 v1 对应项）
 *
 * 其余一律不转：粗体/斜体/删除线/行内码/引用/链接/换行都归 Markdown（§6.2 的责任表），
 * 代码块保留 Markdown 围栏（§4.8 明说简单场景优先用围栏）。
 * 需要参数的东西（颜色、代码块的 lang/name）走插入面板，直接产出 token，不发明语法。
 *
 * 预算是硬约束：转换会让正文变长（`||x||` 5 字符变成约 29 字符），
 * 所以逐处转换、边转边算，转不下就保留原文——宁可少转，不能发不出去。
 */

import { MESSAGE_MAX_LENGTH } from '../limits.ts';
import { formatToken, stampToken } from './compose.ts';

/** 糖的匹配：`||…||` 与 `[stampNNNN]`。两者按出现位置合并处理，保持原文顺序。 */
const SUGAR = /\|\|([^|\n]+)\|\||\[stamp([_-]?\d+)\]/gi;

/**
 * @param text   用户输入的原文
 * @param budget 整条正文的上限（默认 256）
 * @returns 转换后的正文；超出预算的糖保持原样
 */
export function applySugar(text: string, budget = MESSAGE_MAX_LENGTH): string {
  if (!text) return '';
  let out = '';
  let cursor = 0;
  let match: RegExpExecArray | null;
  SUGAR.lastIndex = 0;

  while ((match = SUGAR.exec(text)) !== null) {
    const raw = match[0];
    const plain = text.slice(cursor, match.index);

    const token = match[1] !== undefined
      ? formatToken(match[1], { spoiler: true })
      : stampToken(`stamp${match[2].replace(/^[_-]/, '')}`.toLowerCase());

    // 投影校验：已定稿的部分 + 这段普通文字 + token + **后面还没处理的原文**（按原样算）
    // 仍在预算内才换。每一步都这样算，最后一步的投影就等于最终长度，
    // 所以整体不会超出预算。
    const tail = text.length - (match.index + raw.length);
    if (out.length + plain.length + token.length + tail <= budget) {
      out += plain + token;
    } else {
      out += plain + raw;
    }
    cursor = match.index + raw.length;
  }

  out += text.slice(cursor);
  return out;
}
