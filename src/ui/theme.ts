/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 与上游设计系统同一套 token：nightcord/vendor/sekai-design/
 *   primitives.css  —— 全世界通用的刻度（字号/间距/圆角/动效）
 *   contract.css    —— 语义契约（每个世界都必须定义全部 token）
 *   world-night.css —— 当前应用用的世界（nightcord 自己的紫罗兰）
 *
 * 颜色一律写成 RGB 三元组、用 rgb() 拼透明度，不存十六进制：
 * 上游 contract.css 的注释解释过为什么——同一个颜色有 hex 和三元组两种写法时
 * 一定会漂移（sekai-pass 的 --error-color 就在 #e57373 和 229 115 115 之间错过）。
 * 只有一种写法就不会漂。
 */

import type { TextStyle } from 'react-native';

export type Triple = readonly [number, number, number];

/** 三元组 + 透明度 → RN 认的颜色串。 */
export function rgb(color: Triple, alpha = 1): string {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}

/**
 * world-night 的语义色板（world-night.css:18-53）。
 * 前缀含义按 contract.css：canvas 是桌面，surface 是桌面上的板，
 * surfaceRaised 是再抬一层（弹窗），surfaceSunken 是刻进去的槽（输入框）。
 */
export const color = {
  canvas: [80, 71, 106], // #50476a
  surface: [63, 53, 91], // #3f355b
  surfaceRaised: [43, 38, 51], // #2b2633
  surfaceSunken: [30, 27, 36], // #1e1b24
  surfaceHover: [61, 55, 80], // #3d3750

  line: [255, 255, 255],
  lineStrong: [255, 255, 255],
  divider: [43, 38, 51], // #2b2633

  fg: [255, 255, 255],
  fgMuted: [189, 189, 189], // #bdbdbd
  fgSubtle: [136, 136, 136], // #888
  fgOnAccent: [255, 255, 255],

  accent: [167, 139, 250], // #a78bfa
  accentHover: [196, 181, 253], // #c4b5fd
  accentDeep: [124, 111, 172], // #7c6fac
  accentFill: [124, 111, 172],

  surfaceCard: [47, 39, 63], // #2f273f
  surfaceCardLive: [53, 46, 70], // #352e46

  scrim: [20, 20, 25],

  // 语义色两个世界相同：让 danger 跟着主题变色的系统等于两套系统。
  signal: [255, 85, 0],
  danger: [229, 115, 115],
  success: [129, 199, 132],
  warning: [250, 166, 26],
  info: [56, 189, 248],
} as const satisfies Record<string, Triple>;

/** contract.css: 世界自带的默认透明度（线只有这一条，别处再写就是重复）。 */
export const alpha = {
  line: 0.08,
  lineStrong: 0.2,
  divider: 1,
  scrim: 0.92,
} as const;

/** 常写的三种描边，对应上游的 --sekai-hairline* 简写。 */
export const hairline = {
  /** 卡片/输入框/标签那圈头发丝 */
  base: `1px solid ${rgb(color.line, alpha.line)}`,
  /** 悬停/聚焦时的同一圈，加重 */
  strong: `1px solid ${rgb(color.lineStrong, alpha.lineStrong)}`,
  /** 布局区块之间的结构线（栏底、侧栏边） */
  divider: `1px solid ${rgb(color.divider, alpha.divider)}`,
} as const;

/**
 * 八种身份色，用来把人对上号（contract.css:147-163）。
 * 生成方式：色相锚在 SEKAI 自己的 293°，八等分 45°，亮度统一。
 * 这三个值（主色/墨色）跨世界不许重指，否则同一个人的颜色就变了。
 */
export const identity = [
  [175, 151, 255], // H 293°
  [230, 131, 203], // H 338°
  [251, 129, 125], // H  23°
  [232, 150, 41], // H  68°
  [172, 180, 46], // H 113°
  [64, 199, 134], // H 158°
  [0, 197, 212], // H 203°
  [83, 177, 255], // H 248°
] as const satisfies readonly Triple[];

/** 与上面对应的深色墨，画在亮色底上的字用它。 */
export const identityInk = [
  [65, 51, 105],
  [90, 40, 77],
  [100, 38, 38],
  [93, 51, 0],
  [65, 68, 0],
  [0, 79, 46],
  [0, 76, 85],
  [13, 66, 108],
] as const satisfies readonly Triple[];

/** 上游用 FNV-1a 的末位给昵称分色（ui-manager.js generateAvatar）。 */
export function identityIndex(name: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash & 7;
}

/**
 * 左侧 trim 掉的正是上游 primitives.css 里的同名刻度。
 * 单位：px（RN 里数字即 dp）。
 */
export const text = {
  micro: 10,
  meta: 11,
  label: 12,
  sm: 13,
  md: 14,
  lg: 15,
  xl: 18,
  xxl: 20,
  xxxl: 24,
  display: 32,
} as const;

export const weight = {
  normal: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const satisfies Record<string, TextStyle['fontWeight']>;

export const leading = {
  none: 1,
  tight: 1.4,
  normal: 1.5,
  relaxed: 1.6,
} as const;

export const space = {
  xxs: 2,
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  xxl: 20,
  xxxl: 24,
  huge: 32,
  giant: 48,
} as const;

export const radius = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 18,
  xxl: 24,
  full: 9999,
} as const;

/**
 * 等宽字体在上游是 JetBrains Mono，这里用平台自带的 monospace：
 * 打包一份字体要多几 MB，而且上游那几个字族的授权没有在仓库里写清楚。
 */
export const font = {
  mono: 'monospace',
} as const;

export const duration = {
  instant: 100,
  fast: 150,
  normal: 200,
  slow: 300,
} as const;

/**
 * 阴影不是一个抽象的「重要性」阶梯：场景里光源固定在上方偏左，
 * 影子只回答「这东西多大、离底下那张板多远」，所以按尺寸挑而不是按重要性挑。
 */
export const elevation = {
  1: { shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 2, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  2: { shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 4 }, elevation: 4 },
  3: { shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 8 }, elevation: 8 },
} as const;
