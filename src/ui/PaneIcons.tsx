/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 底部导航用的三个图标。路径直接抄上游 index.html 的 navigation-rail
 * （viewBox 统一 32×32），保证和网页端的形状是同一个。
 */

import Svg, { Circle, Path, Rect } from 'react-native-svg';

type IconProps = { size?: number; color: string };

/** 房间（上游 navigation-rooms 的 2×2 方块） */
export function RoomsIcon({ size = 20, color }: IconProps) {
  const stroke = { stroke: color, strokeWidth: 1.8, fill: 'none' as const };
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32">
      <Rect x={4} y={4} width={9} height={9} rx={1.5} {...stroke} />
      <Rect x={19} y={4} width={9} height={9} rx={1.5} {...stroke} />
      <Rect x={4} y={19} width={9} height={9} rx={1.5} {...stroke} />
      <Rect x={19} y={19} width={9} height={9} {...stroke} />
    </Svg>
  );
}

/** 私信（上游 navigation-dm 的纸飞机） */
export function DmIcon({ size = 20, color }: IconProps) {
  const stroke = { stroke: color, strokeWidth: 1.65, fill: 'none' as const, strokeLinejoin: 'round' as const };
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32">
      <Path d="m2.8 2.8 26.4 8.8-11 6.6-6.6 11Z" {...stroke} />
      <Path d="m2.8 2.8 15.4 15.4" {...stroke} />
    </Svg>
  );
}

/** 好友（上游 navigation-friends 的双人） */
export function FriendsIcon({ size = 20, color }: IconProps) {
  const stroke = { stroke: color, strokeWidth: 1.8, fill: 'none' as const, strokeLinecap: 'round' as const };
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32">
      <Circle cx={12} cy={10} r={5} {...stroke} />
      <Path d="M2.5 28v-3a8 8 0 0 1 8-8h3a8 8 0 0 1 8 8v3" {...stroke} />
      <Path d="M22 5a5 5 0 0 1 0 10" {...stroke} />
      <Path d="M25 18a7 7 0 0 1 4.5 6.5V28" {...stroke} />
    </Svg>
  );
}
