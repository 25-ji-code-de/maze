/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * `<color=#rrggbb>` 的取色规则。规范 §4.1 允许 **3/6/8** 位 hex（8 位最后两位是透明度），
 * 网页端只认 3/6 —— 这里按规范补齐。补光只作用在 RGB 上，alpha 原样保留。
 * 先校验 hex，再按 WCAG 相对亮度补光——深色底上直接把 #330000 画出来等于看不见，
 * 所以亮度低于 0.45 的一律掺 60% 白（保色相、提明度）。preserve（truecolor）
 * 跳过这一步，原样用，代价是可能看不清。
 */

/** WCAG 亮度阈值：上游注释说 Nightcord 底色亮度约 0.05，0.45 才有足够对比。 */
export const LUMINANCE_FLOOR = 0.45;
/** 补光时掺白比例。 */
const WHITEN = 0.6;

const VALID_HEX = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

/**
 * 拆成「RGB 部分 + alpha 部分」，统一小写。
 * #ABC → {rgb:'#aabbcc', alpha:''}；#aabbcc80 → {rgb:'#aabbcc', alpha:'80'}
 */
export function splitHex(hex: string): { rgb: string; alpha: string } | null {
  // 统一小写：同一个颜色不该因为写法大小写不同而产出两个字符串
  const body = hex.replace(/^#/, '').toLowerCase();
  if (body.length === 3) {
    const expanded = body
      .split('')
      .map((character) => character + character)
      .join('');
    return { rgb: `#${expanded}`, alpha: '' };
  }
  if (body.length === 6) return { rgb: `#${body}`, alpha: '' };
  if (body.length === 8) return { rgb: `#${body.slice(0, 6)}`, alpha: body.slice(6) };
  return null;
}

/** 只要 RGB 那六位；不是合法写法就返回 null。 */
export function expandHex(hex: string): string | null {
  return splitHex(hex)?.rgb ?? null;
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

/** 亮度不够就掺白，够了原样返回；8 位写法保留它自己的 alpha。 */
export function ensureLuminance(hex: string): string {
  const parts = splitHex(hex);
  if (!parts) return '#ffffff';
  const { rgb: base, alpha } = parts;
  if (relativeLuminance(base) >= LUMINANCE_FLOOR) return `${base}${alpha}`;
  const r = parseInt(base.slice(1, 3), 16) / 255;
  const g = parseInt(base.slice(3, 5), 16) / 255;
  const b = parseInt(base.slice(5, 7), 16) / 255;
  return `#${channel(r)}${channel(g)}${channel(b)}${alpha}`;
}

/**
 * 把描述里的颜色算成最终要画的值。
 *
 * @param raw      `#rgb` / `#rrggbb` / `#rrggbbaa`（`#` 可省）
 * @param preserve truecolor 模式：不改亮度
 * @returns 合法颜色的规范化写法（小写、保留 alpha）；非法输入回退 `#ffffff`
 */
export function textColor(raw: string, preserve = false): string {
  const normalized = raw.startsWith('#') ? raw : `#${raw}`;
  if (!VALID_HEX.test(normalized)) return '#ffffff';
  if (preserve) {
    const parts = splitHex(normalized);
    return parts ? `${parts.rgb}${parts.alpha}` : '#ffffff';
  }
  return ensureLuminance(normalized);
}
