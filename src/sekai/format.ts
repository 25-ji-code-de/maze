/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 渲染器里两个纯格式化函数，抽出来是为了能单测（.tsx 进不了 node --test）。
 */

/** 文件体积：上游按 kB 记，≥1024 转 MB。 */
export function fileSizeLabel(raw: string | undefined): string {
  if (raw == null || raw === '') return '';
  const kb = Number(raw);
  if (!Number.isFinite(kb)) return '';
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} kB`;
}

/** 时长：上游 _formatTime → m:ss。 */
export function formatTime(seconds: number | string | undefined): string {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  const total = Math.max(0, Math.round(value));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
