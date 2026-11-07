/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * `<color=#rrggbb>` 的取色规则，逐条对齐上游 sekai-renderer.js 的 renderColor：
 * 先校验 hex，再按 WCAG 相对亮度补光——深色底上直接把 #330000 画出来等于看不见，
 * 所以亮度低于 0.45 的一律掺 60% 白（保色相、提明度）。preserve（truecolor）
 * 跳过这一步，原样用，代价是可能看不清。
 */

/** WCAG 亮度阈值：上游注释说 Nightcord 底色亮度约 0.05，0.45 才有足够对比。 */
export const LUMINANCE_FLOOR = 0.45;
/** 补光时掺白比例。 */
const WHITEN = 0.6;

const VALID_HEX = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/;

/** #ABC → #AABBCC；不是 3/6 位就返回 null。 */
export function expandHex(hex: string): string | null {
  // 统一小写：同一个颜色不该因为写法大小写不同而产出两个字符串
  const body = hex.replace(/^#/, '').toLowerCase();
  if (body.length === 3) {
    return `#${body
      .split('')
      .map((character) => character + character)
      .join('')}`;
  }
  if (body.length === 6) return `#${body}`;
  return null;
}

/** 相对亮度（0–1）。 */
export function relativeLuminance(hex: string): number {
  const expanded = expandHex(hex);
  if (!expanded) return 0;
  const r = parseInt(expanded.slice(1, 3), 16) / 255;
  const g = parseInt(expanded.slice(3, 5), 16) / 255;
  const b = parseInt(expanded.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const channel = (value: number): string =>
  Math.round((value + (1 - value) * WHITEN) * 255)
    .toString(16)
    .padStart(2, '0');

/** 亮度不够就掺白，够了原样返回。 */
export function ensureLuminance(hex: string): string {
  const expanded = expandHex(hex);
  if (!expanded) return '#ffffff';
  if (relativeLuminance(expanded) >= LUMINANCE_FLOOR) return expanded;
  const r = parseInt(expanded.slice(1, 3), 16) / 255;
  const g = parseInt(expanded.slice(3, 5), 16) / 255;
  const b = parseInt(expanded.slice(5, 7), 16) / 255;
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/**
 * 把描述里的颜色算成最终要画的值。
 *
 * @param raw      `#rrggbb` / `rrggbb` / `#rgb`
 * @param preserve truecolor 模式：不改亮度
 * @returns 合法的 `#rrggbb`；非法输入按上游回退 `#ffffff`
 */
export function textColor(raw: string, preserve = false): string {
  const normalized = raw.startsWith('#') ? raw : `#${raw}`;
  if (!VALID_HEX.test(normalized)) return '#ffffff';
  return preserve ? (expandHex(normalized) ?? '#ffffff') : ensureLuminance(normalized);
}
