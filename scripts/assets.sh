#!/usr/bin/env bash
#
# Nightcord Relay - 第三方客户端（Expo）
# Copyright (C) 2026 The 25-ji-code-de Team
# SPDX-License-Identifier: AGPL-3.0-only
#
# 从上游 nightcord/icons/ 生成本地图标资源。可重复执行。
#
#   ./scripts/assets.sh                       # 从 ../nightcord/icons 取
#   NIGHTCORD_ICONS=/path/to/icons ./scripts/assets.sh
#
# 上游 Mark 的几何（nightcord-mark.svg 的整数网格）：外圆 R16、内圆 r12 内切，
# 两只眼睛 r2 —— 本脚本只做缩放与居中，不重画任何一笔。

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${NIGHTCORD_ICONS:-$ROOT/../nightcord/icons}"
OUT="$ROOT/assets"
BRAND="$OUT/brand"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

for tool in magick rsvg-convert; do
  command -v "$tool" >/dev/null || { echo "缺工具：$tool" >&2; exit 1; }
done

for file in nightcord-mark.svg nightcord-logotype.svg nightcord-wordmark.svg; do
  [[ -f "$SRC/$file" ]] || { echo "上游缺文件：$SRC/$file" >&2; exit 1; }
done

mkdir -p "$BRAND"

# --- 品牌矢量：原样同步，供 react-native-svg 内联 ---
cp "$SRC/nightcord-mark.svg" "$SRC/nightcord-logotype.svg" "$SRC/nightcord-wordmark.svg" "$BRAND/"

# --- 应用图标：沿用官方圆盘稿，只上采样，不重新设计 ---
magick "$SRC/icon-512.png" -filter Lanczos -resize 1024x1024 "$OUT/icon.png"

# --- 按比例渲染完整 SVG（保留 viewBox 自带留白），居中放回透明底 ---
# $1 = 输出路径, $2/$3 = 缩放比例（分母默认 100）
compose_mark() {
  local out="$1" numerator="$2" denominator="${3:-100}" px
  px=$(((1024 * numerator + denominator / 2) / denominator))
  rsvg-convert -w "$px" -h "$px" "$BRAND/nightcord-mark.svg" -o "$TMP/mark.png"
  magick "$TMP/mark.png" -background none -gravity center -extent 1024x1024 "$out"
}

# Android 前景层是 108dp，常规遮罩显示中央 72dp；外围用于裁切和动效。
# 把完整的 48×48 viewBox 映射到这 72dp，保留 SVG 自带的边距：
# 墨迹直径 = 32/48 × 72 = 48dp，约占可见图标的 2/3。
# 旧的 88% 虽在 66dp 安全区内，显示时墨迹仍占约 88%，边距过小。
compose_mark "$OUT/adaptive-icon.png" 72 108
# Android 13 主题图标：同一张 alpha 蒙版，系统自己上色
cp "$OUT/adaptive-icon.png" "$OUT/monochrome-icon.png"

# 启动图：imageWidth=160dp 时墨迹约 88dp，留白更多
compose_mark "$OUT/splash-icon.png" 55

# 通知栏小图标：96²，Android 只取 alpha 通道染色，所以白色即正确
rsvg-convert -w 96 -h 96 "$BRAND/nightcord-mark.svg" -o "$TMP/notif.png"
magick "$TMP/notif.png" -background none -gravity center -extent 96x96 "$OUT/notification-icon.png"

echo "已生成："
for file in icon adaptive-icon monochrome-icon splash-icon notification-icon; do
  printf '  %-22s %s\n' "$file.png" "$(magick identify -format '%wx%h' "$OUT/$file.png")"
done
