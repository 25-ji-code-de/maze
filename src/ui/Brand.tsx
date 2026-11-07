/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 官方品牌图形。几何与上游 icons/ 下的 SVG 逐笔相同（脚本 ../scripts/assets.sh 会把
 * 原始 SVG 同步到 assets/brand/，这里的 d 就是从它们里面抄出来的）。
 *
 * 三个都是纯白/单色路径，颜色由 color 决定，尺寸按宽度等比。
 */

import Svg, { G, Path } from 'react-native-svg';

const MARK_D =
  'M41 24 A16 16 0 1 1 9 24 A16 16 0 0 1 41 24 Z M41 24 A12 12 0 1 1 17 24 A12 12 0 0 1 41 24 Z M27 24 A2 2 0 1 1 23 24 A2 2 0 0 1 27 24 Z M35 24 A2 2 0 1 1 31 24 A2 2 0 0 1 35 24 Z';

/** 上游的手绘小写字，按 n i g h t c o r d 顺序。x 是各自在图里的横向偏移。 */
const LETTERS: ReadonlyArray<{ x: number; d: string }> = [
  { x: 226, d: 'M0 156V54H14.5V72C21 58 34 51.5 49.5 51.5C76.8 51.5 91.5 68.8 91.5 96V156H76.5V97.2C76.5 76.8 67.5 65.4 49 65.4C29.7 65.4 15 79.6 15 100.6V156Z' },
  { x: 332.5, d: 'M2.5 54H17.5V156H2.5Z M20 25A10 10 0 1 1 0 25A10 10 0 0 1 20 25Z' },
  { x: 367.5, d: 'M104 54V150C104 181 85 198 56 198C32 198 13 186 6 169C19 179 35 184 55 184C77 184 89 172 89 150V137C81 151 67 158 50 158C19.5 158 0 136 0 105C0 74 19.5 52 50 52C67 52 81 59 89 73V54Z M89 105C89 81.2 75.1 66 53 66C30.1 66 15 81.2 15 105C15 128.8 30.1 144 53 144C75.1 144 89 128.8 89 105Z' },
  { x: 485.5, d: 'M0 156V16H15V72C21 58 34 51.5 49.5 51.5C76.8 51.5 91.5 68.8 91.5 96V156H76.5V97.2C76.5 76.8 67.5 65.4 49 65.4C29.7 65.4 15 79.6 15 100.6V156Z' },
  { x: 587, d: 'M19 26H34V54H56V67.5H34V126.5C34 139.4 39.2 144 49 144C51.8 144 54.7 143.6 57 142.8V155.5C53.3 156.9 49.3 157.5 45 157.5C27.5 157.5 19 147.8 19 128V67.5H0V54H19Z' },
  { x: 655, d: 'M95.611 76.134A52 53 0 1 0 95.611 133.866L89.547 126.241A40 39 0 1 1 89.547 83.759Z' },
  { x: 762.611, d: 'M104 105A52 53 0 1 1 0 105A52 53 0 0 1 104 105Z M89 105A37 39 0 1 1 15 105A37 39 0 0 1 89 105Z' },
  { x: 876.611, d: 'M0 156V54H14.5V76C20 60 32 51.5 47.5 51.5C53 51.5 58.5 52.5 62 54.5L57.5 67.8C54.3 66.6 50.7 66 46.5 66C27.6 66 15 81 15 104.5V156Z' },
  { x: 945.611, d: 'M89 16H104V156H89V137C81 151 67 158 50 158C19.5 158 0 136 0 105C0 74 19.5 52 50 52C67 52 81 59 89 73Z M89 105C89 81.2 75.1 66 53 66C30.1 66 15 81.2 15 105C15 128.8 30.1 144 53 144C75.1 144 89 128.8 89 105Z' },
];

function Lettering() {
  return (
    <>
      {LETTERS.map((letter) => (
        <Path key={letter.x} d={letter.d} transform={`translate(${letter.x} 0)`} />
      ))}
    </>
  );
}

export type BrandProps = {
  /** 渲染宽度（px）；高度按原始比例算 */
  width?: number;
  color?: string;
};

/** 只有月牙 mark。宽高相同。 */
export function BrandMark({ width = 32, color = '#FFFFFF' }: BrandProps) {
  return (
    <Svg width={width} height={width} viewBox="0 0 48 48">
      <Path d={MARK_D} fill={color} fillRule="evenodd" />
    </Svg>
  );
}

/** 细线文字标志（只有 "Nightcord" 字，没有 mark），856×216。 */
export function BrandLogotype({ width = 120, color = '#FFFFFF' }: BrandProps) {
  return (
    <Svg width={width} height={(width * 216) / 856} viewBox="0 0 856 216">
      <G fill={color} fillRule="evenodd" transform="translate(-210 4)">
        <Lettering />
      </G>
    </Svg>
  );
}

/** mark + 文字，1084×216。 */
export function BrandWordmark({ width = 200, color = '#FFFFFF' }: BrandProps) {
  return (
    <Svg width={width} height={(width * 216) / 1084} viewBox="0 0 1084 216">
      <G fill={color} fillRule="evenodd" transform="translate(0 4)">
        <Path d={MARK_D} transform="matrix(4.6875 0 0 4.6875 -10.1875 -26.5)" />
        <Lettering />
      </G>
    </Svg>
  );
}
