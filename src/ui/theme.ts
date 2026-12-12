/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 与上游设计系统同一套 token：nightcord/vendor/sekai-design/
 *   primitives.css  —— 全世界通用的刻度（字号/间距/圆角/动效）
 *   contract.css    —— 语义契约（每个世界都必须定义全部 token）
 *   world-night.css —— 当前应用用的世界（nightcord 自己的紫罗兰）
 *   palettes.css    —— 配色三选一（gray-purple / indigo / plum-orchid）
 *
 * 颜色一律写成 RGB 三元组、用 rgb() 拼透明度，不存十六进制：
 * 上游 contract.css 的注释解释过为什么——同一个颜色有 hex 和三元组两种写法时
 * 一定会漂移（sekai-pass 的 --error-color 就在 #e57373 和 229 115 115 之间错过）。
 * 只有一种写法就不会漂。
 *
 * 换配色：setPalette() 改 color 并 bump version；组件用 useStyles(factory)
 * 在 version 变化时重跑 StyleSheet.create——模块级 create 会在首次 import
 * 时把 rgb() 算死，只改 color 对象画布不会跟着变。
 */

import { useMemo, useSyncExternalStore } from 'react';
import type { TextStyle } from 'react-native';
import type { PaletteId } from '../config';

export type Triple = readonly [number, number, number];

/** 三元组 + 透明度 → RN 认的颜色串。 */
export function rgb(color: Triple, alpha = 1): string {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}

/**
 * world-night 的语义色板（world-night.css:18-53）。
 * 前缀含义按 contract.css：canvas 是桌面，surface 是桌面上的板，
 * surfaceRaised 是再抬一层（弹窗），surfaceSunken 是刻进去的槽（输入框）。
 * 可被 setPalette 覆盖；语义色（danger 等）三套配色共用。
 */
export const color: Record<string, Triple> = {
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
};

/** 可被配色覆盖的键（语义色/scrim 不进表）。 */
type PaletteTokens = Partial<Record<string, Triple>>;

/**
 * 上游 nightcord/css/palettes.css 的 --nc-* → mobile 语义键。
 * gray-purple 即当前默认（与 world-night 一致）。
 */
export const PALETTES: Record<PaletteId, PaletteTokens> = {
  'gray-purple': {
    canvas: [80, 71, 106],
    surface: [63, 53, 91],
    surfaceRaised: [43, 38, 51],
    surfaceSunken: [30, 27, 36],
    surfaceHover: [61, 55, 80],
    surfaceCard: [47, 39, 63],
    surfaceCardLive: [53, 46, 70],
    line: [255, 255, 255],
    lineStrong: [255, 255, 255],
    divider: [43, 38, 51],
    fg: [255, 255, 255],
    fgMuted: [189, 189, 189],
    fgSubtle: [136, 136, 136],
    fgOnAccent: [255, 255, 255],
    accent: [167, 139, 250],
    accentHover: [196, 181, 253],
    accentDeep: [124, 111, 172],
    accentFill: [124, 111, 172],
  },
  indigo: {
    canvas: [61, 64, 112],
    surface: [46, 47, 91],
    surfaceRaised: [36, 38, 66],
    surfaceSunken: [30, 32, 60],
    surfaceHover: [54, 55, 97],
    surfaceCard: [36, 38, 66],
    surfaceCardLive: [46, 49, 82],
    line: [211, 220, 248],
    lineStrong: [211, 220, 248],
    divider: [33, 35, 67],
    fg: [238, 242, 255],
    fgMuted: [190, 197, 227],
    fgSubtle: [159, 169, 205],
    fgOnAccent: [255, 255, 255],
    accent: [181, 189, 245],
    accentHover: [211, 220, 248],
    accentDeep: [84, 90, 149],
    accentFill: [84, 90, 149],
  },
  'plum-orchid': {
    canvas: [63, 51, 82],
    surface: [46, 36, 61],
    surfaceRaised: [38, 29, 51],
    surfaceSunken: [51, 40, 68],
    surfaceHover: [58, 45, 80],
    surfaceCard: [54, 43, 71],
    surfaceCardLive: [71, 58, 92],
    line: [239, 235, 245],
    lineStrong: [239, 235, 245],
    divider: [36, 28, 48],
    fg: [239, 235, 245],
    fgMuted: [178, 168, 192],
    fgSubtle: [133, 122, 153],
    fgOnAccent: [255, 255, 255],
    accent: [210, 163, 232],
    accentHover: [231, 205, 248],
    accentDeep: [123, 92, 149],
    accentFill: [123, 92, 149],
  },
};

type ThemeState = { palette: PaletteId; version: number };

type Listener = () => void;

class ThemeStore {
  private state: ThemeState = { palette: 'gray-purple', version: 0 };
  private listeners = new Set<Listener>();

  getState = (): ThemeState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<ThemeState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

export const themeStore = new ThemeStore();

/** 非组件代码（纯渲染函数）注册的样式重建回调。 */
const themeRefreshers = new Set<() => void>();

/** 主题变化时跑一次；返回取消注册。 */
export function onThemeChange(fn: () => void): () => void {
  themeRefreshers.add(fn);
  return () => {
    themeRefreshers.delete(fn);
  };
}

/** 应用配色并通知样式重建；同 id 不重复 bump。 */
export function setPalette(id: PaletteId): void {
  const tokens = PALETTES[id];
  if (!tokens) return;
  const current = themeStore.getState();
  if (current.palette === id && current.version > 0) return;
  Object.assign(color, tokens);
  themeStore.set({ palette: id, version: current.version + 1 });
  for (const refresh of themeRefreshers) {
    try {
      refresh();
    } catch {
      /* 单个注册方失败不影响其它 */
    }
  }
}

export function useThemeVersion(): number {
  return useSyncExternalStore(themeStore.subscribe, () => themeStore.getState().version);
}

/**
 * 按主题版本重建 StyleSheet。factory 内照旧写 rgb(color.x)——
 * 调用时 color 已是 setPalette 之后的值。
 */
export function useStyles<T>(create: () => T): T {
  const version = useThemeVersion();
  // create 每次渲染都是新闭包，但只依赖 version：配色没变就不重算
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(create, [version]);
}

/** contract.css: 世界自带的默认透明度（线只有这一条，别处再写就是重复）。 */
export const alpha = {
  line: 0.08,
  lineStrong: 0.2,
  divider: 1,
  scrim: 0.92,
} as const;

/**
 * 头像八色，档位顺序与 @sekai/design v0.1.1 一致，文字统一为白色。
 * 来源：https://github.com/25-ji-code-de/sekai-design/blob/v0.1.1/tokens/contract.css
 */
export const identity = [
  [212, 47, 133], // 粉红
  [128, 98, 205], // 浅紫
  [0, 184, 165], // 青绿
  [227, 98, 166], // 浅粉
  [124, 58, 237], // 深紫
  [0, 180, 83], // 绿色
  [221, 49, 53], // 红色
  [154, 85, 155], // 默认紫
] as const satisfies readonly Triple[];

/** 与上面八档对应的白色首字母。 */
export const identityInk = [
  [255, 255, 255],
  [255, 255, 255],
  [255, 255, 255],
  [255, 255, 255],
  [255, 255, 255],
  [255, 255, 255],
  [255, 255, 255],
  [255, 255, 255],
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
