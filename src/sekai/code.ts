/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * `Code` 的 `lines` 描述（规范 §4.8）：要高亮的行号，写法形如 `1,3-5,12`。
 * 网页端没实现这一条，这里按规范补上。
 */

/**
 * 把 `lines` 描述解析成 1-based 行号集合。
 *
 * 容错按「解析不了的部分就当没说」处理——高亮是装饰，不该因为写错一个破折号
 * 就整段代码渲染失败。
 *
 * @example parseLineSpec('1,3-5,12') // Set {1,3,4,5,12}
 */
export function parseLineSpec(spec: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!spec) return out;

  for (const part of spec.split(',')) {
    const piece = part.trim();
    if (!piece) continue;

    const range = /^(\d+)\s*-\s*(\d+)$/.exec(piece);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from <= 0 || to <= 0 || to < from) continue;
      // 上限兜一层：别让 lines=1-999999 这种输入把界面卡死
      const capped = Math.min(to, from + 999);
      for (let line = from; line <= capped; line += 1) out.add(line);
      continue;
    }

    if (/^\d+$/.test(piece)) {
      const line = Number(piece);
      if (line > 0) out.add(line);
    }
    // 其它写法（拼错、空串）直接忽略
  }
  return out;
}

/** 有高亮需求时才需要按行拆开渲染，避免影响没有 lines 的普通代码块排版。 */
export function hasHighlight(spec: string | undefined): boolean {
  return parseLineSpec(spec).size > 0;
}
