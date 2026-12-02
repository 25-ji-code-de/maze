/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 把 SEKAiv2 token 里的资源字段解析成能取的 URL。逐条对齐上游
 * sekai-renderer.js 的 resolveResource / renderStamp：
 *
 *   - 绝对 URL / 协议相对 //host / data: → 原样
 *   - 纯 UUID → {资源站}/{images|files|stickers}/{uuid}
 *   - 其它（老式存储键，形如 uid/file.ext）→ {存储站}/{key}
 *
 * 表情贴纸（stamp）另有一套：库里的编号要归一成 stampNNNN 再去 CDN 取。
 */

/** 图片/文件走 R2。 */
export const RESOURCE_BASE = 'https://r2.nightcord.de5.net';
/** 老式存储键的前缀，目前与资源站同源。 */
export const STORAGE_BASE = RESOURCE_BASE;
/** 官方表情贴纸库。 */
export const STICKER_DIR = 'https://sticker.nightcord.de5.net/stickers';

export type ResourceKind = 'image' | 'file' | 'sticker';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STAMP_NAME = /^stamp[_-]?\d+$/i;
const STAMP_DIGITS = /^\d+$/;

export function resolveResource(payload: string, kind: ResourceKind = 'file'): string {
  const trimmed = (payload ?? '').trim();
  if (!trimmed) return '';
  // 已经能直接取的不动它
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//') || trimmed.startsWith('data:')) {
    return trimmed;
  }

  const clean = trimmed.replace(/^\//, '');
  // 上游 81ae3c5：UUID 容忍内部空白/%20（消息里换行粘连、复制带空格都会出现）。
  // 只影响 UUID 判定和拼接；老式存储键/URL 保持原样。
  const uuidCandidate = clean.replace(/\s|%20/g, '');
  if (UUID.test(uuidCandidate)) {
    const folder = kind === 'image' ? 'images' : kind === 'sticker' ? 'stickers' : 'files';
    return `${RESOURCE_BASE}/${folder}/${uuidCandidate}`;
  }
  return `${STORAGE_BASE}/${clean}`;
}

/** 描述里的布尔值：上游接受 true/1/yes 与 false/0/no。 */
export function descBool(
  desc: Record<string, string> | undefined,
  key: string,
  fallback = false,
): boolean {
  const raw = desc?.[key];
  if (raw == null || raw === '') return fallback;
  const value = String(raw).toLowerCase();
  if (value === 'true' || value === '1' || value === 'yes') return true;
  if (value === 'false' || value === '0' || value === 'no') return false;
  return fallback;
}

/**
 * 贴纸编号归一：`0042` / `stamp0042` / `stamp_0042` 都指向 `stamp0042.png`。
 * 非数字的库内编码（老的 category_label）原样拼。
 */
export function stampSource(idOrName: string): string {
  const raw = (idOrName ?? '').trim();
  if (!raw) return '';
  let stampName: string;
  if (STAMP_NAME.test(raw)) stampName = `stamp${raw.replace(/^stamp[_-]?/i, '')}`;
  else if (STAMP_DIGITS.test(raw)) stampName = `stamp${raw}`;
  else stampName = raw;
  return `${STICKER_DIR}/${encodeURIComponent(stampName.toLowerCase())}.png`;
}
