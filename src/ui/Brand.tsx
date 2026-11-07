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
  { x: 227, d: 'M0 156V54H17V74C25 58 42 51.5 59 51.5C80.5 51.5 91.5 66.5 91.5 90V156H74V91.5C74 74.75 69.5 67.7 56 67.7C37.75 67.7 17.5 81.5 17.5 103V156Z' },
  { x: 334, d: 'M1.9 54H18.1V156H1.9Z M20.54 25A10.54 10.54 0 1 1 -0.54 25A10.54 10.54 0 0 1 20.54 25Z' },
  { x: 367.5, d: 'M104 54V150C104 181 85 198 56 198C32 198 13 186 6 169C19 179 35 184 55 184C77 184 89 172 89 150V137C81 151 67 158 50 158C19.5 158 0 136 0 105C0 74 19.5 52 50 52C67 52 81 59 89 73V54Z M89 105C89 81.2 75.1 66 53 66C30.1 66 15 81.2 15 105C15 128.8 30.1 144 53 144C75.1 144 89 128.8 89 105Z' },
  { x: 487.5, d: 'M0 156V16H14.2V74C23.68 58 42 51.5 59 51.5C80.5 51.5 91.5 66.5 91.5 90V156H77.3V91.5C77.3 73.1 70.82 64.664 56 64.664C36.76 64.664 14.2 80.84 14.2 103V156Z' },
  { x: 586.5, d: 'M19.7 26H33.3V54H56V66.24H33.3V126.5C33.3 140.282 39.2 145.26 49 145.26C51.8 145.26 54.7 144.897333 57 143.985333V155.5C53.3 156.9 49.3 157.5 45 157.5C28.2 157.5 19.7 147.8 19.7 128V66.24H0V54H19.7Z' },
  { x: 657, d: 'M95.147256 84.5A49.5 53 0 1 0 95.147256 125.5A44.044861 40.866667 0 1 1 95.147256 84.5Z' },
  { x: 761.111, d: 'M104 105A52 53 0 1 1 0 105A52 53 0 0 1 104 105Z M95.7 103.937778C95.7 80.568889 81.251351 63.573333 57.17027 63.573333C34.159459 63.573333 16.5 81.1 16.5 106.062222C16.5 129.962222 30.948649 146.426667 54.494595 146.426667C79.110811 146.426667 95.7 128.368889 95.7 103.937778Z' },
  { x: 878.611, d: 'M0 156V54H11.3V76C20 60 32 51.5 47.5 51.5C53 51.5 58.5 52.5 62 54.5L58.46 64.962667C55.196 63.592 50.017333 62.906667 46.5 62.906667C27.6 62.906667 11.8 81 11.8 104.5V156Z' },
  { x: 943.611, d: 'M92.8 16H104V156H92.8V137C81 151 67 158 50 158C19.5 158 0 136 0 105C0 74 19.5 52 50 52C67 52 81 59 92.8 73Z M92.8 105C92.8 79.035624 77.472432 62.453333 53.102703 62.453333C27.850811 62.453333 11.2 79.035624 11.2 105C11.2 130.964376 27.850811 147.546667 53.102703 147.546667C77.472432 147.546667 92.8 130.964376 92.8 105Z' },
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
