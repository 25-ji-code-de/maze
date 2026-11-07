/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 图片的占位盒计算。照抄上游 sekai-renderer.js 的 _applyImageBox：
 *
 *   .sekai-image-large   max-width: 400px
 *   .sekai-image-small   max-width: 200px
 *   .sekai-image-content max-height: 400px
 *
 * 上游之所以要算这个盒子，是因为加载前那块占位是固定 400×225 的横屏比例，
 * 竖图和方图一加载就把整页顶下去。先按 w/h 算出真实显示尺寸、加载完再交还
 * 自然排版，就不会跳。这里做同一件事，只是把 CSS 换成 RN 的数字。
 */

export const IMAGE_LARGE_THRESHOLD = 400;
const MAX_LARGE_WIDTH = 400;
const MAX_SMALL_WIDTH = 200;
export const MAX_IMAGE_HEIGHT = 400;

export type ImageBox = {
  /** 显示宽度（窄屏还要再受 maxWidth: '100%' 约束） */
  width: number;
  /** 显示高度，按原始比例算出来 */
  height: number;
  /** 上游的 large / small 两档 */
  large: boolean;
};

/**
 * @param width  描述里的 w
 * @param height 描述里的 h
 * @returns 拿不到合法的 w/h 就返回 null，调用方不做预留
 */
export function imageBox(width: unknown, height: unknown): ImageBox | null {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;

  const large = w > IMAGE_LARGE_THRESHOLD;
  const maxWidth = large ? MAX_LARGE_WIDTH : MAX_SMALL_WIDTH;
  let boxWidth = Math.min(w, maxWidth);
  let boxHeight = (boxWidth * h) / w;
  if (boxHeight > MAX_IMAGE_HEIGHT) {
    boxHeight = MAX_IMAGE_HEIGHT;
    boxWidth = (boxHeight * w) / h;
  }
  return { width: Math.max(1, Math.round(boxWidth)), height: Math.max(1, Math.round(boxHeight)), large };
}

/**
 * 贴纸尺寸。上游给了两档，手机取小的一档：
 *   单贴纸  max 120px（app-shell.css `--sticker-size`，≤480px 宽时 80）
 *   行内    height 60px（≤600px 宽时 48）
 */
export function stickerSize(viewportWidth: number, single: boolean): number {
  if (single) return viewportWidth <= 480 ? 80 : 120;
  return viewportWidth <= 600 ? 48 : 60;
}

/** 加载中的图片占位：上游 `.sekai-image-container.loading` 是 min(400, 100%) × 225。 */
export const IMAGE_PLACEHOLDER_WIDTH = 400;
export const IMAGE_PLACEHOLDER_HEIGHT = 225;
