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
# 上游 Mark 的几何（nightsord-mark.svg 的整数网格）：外圆 R16、内圆 r12 内切，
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

# --- 把 mark 缩到画布的 pct%，居中放回透明底 ---
# $1 = 输出路径, $2 = 百分比
compose_mark() {
  local out="$1" pct="$2" px
  px=$((1024 * pct / 100))
  rsvg-convert -w "$px" -h "$px" "$BRAND/nightcord-mark.svg" -o "$TMP/mark.png"
  magick "$TMP/mark.png" -background none -gravity center -extent 1024x1024 "$out"
}

# 自适应图标：mark 缩到画布的 88%，实际墨迹约 59%（mark 自身在 48 viewBox 里只占 32），
# 正好落在 Android 自适应图标的 66dp 安全区里，系统怎么裁都不切到笔划
compose_mark "$OUT/adaptive-icon.png" 88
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
