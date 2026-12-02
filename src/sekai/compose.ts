/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 生成 SEKAI v2 token（发送端）。渲染器已经有了，这里补上「发出去」的一半。
 *
 * 三条约束决定了写法：
 *   1. 描述值必须按 §3.4 百分号编码（`; = : < > %` 和空格），否则会把 token 本身撕开；
 *   2. 正文硬上限 256 字符（服务端拒收），而 base64 会把内容撑大约 4/3 ——
 *      所以 §3.5 的「Raw 默认、必要时 base64」在这里是预算问题而不只是安全问题；
 *   3. 预算算法与网页端 ui-manager.js 的 _buildSekaiV2Token 保持一致：
 *      按字段优先级依次塞，塞不下先裁可编码的值，固定值（数字之类）直接跳过。
 */

import { MESSAGE_MAX_LENGTH } from '../limits.ts';

export type TokenField = {
  key: string;
  value: string | number | null | undefined;
  /** false 表示「不能截断的值」（数字、枚举），塞不下就整条丢掉 */
  encode?: boolean;
};

/**
 * §3.4 的百分号编码。
 *
 * 只编码会破坏语法的字符与空格，其它（包括中文）保持原样——
 * 上游渲染器用 decodeURIComponent 还原，不受影响，中文不编码还省预算。
 */
export function encodeDescValue(raw: string): string {
  return String(raw)
    .replace(/%/g, '%25')
    .replace(/;/g, '%3B')
    .replace(/=/g, '%3D')
    .replace(/:/g, '%3A')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/ /g, '%20');
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** UTF-8 → Base64。RN 没有 Buffer，这里手写（tokenize.ts 里有配套的解码）。 */
export function encodeBase64Utf8(text: string): string {
  const bytes: number[] = [];
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }

  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : B64[c & 63];
  }
  return out;
}

/** 正文里出现这些就会把 token 撕开，必须走 base64。 */
export function needsBase64(payload: string, multiline = false): boolean {
  if (payload.includes('<$SEKAI:')) return true;
  if (multiline) return payload.split('\n').some((line) => line.trim() === '<&SEKAI>');
  return payload.includes('>');
}

/** 按编码后的长度裁剪原串（二分），用于把超预算的描述值压进去。 */
function clipToEncodedBudget(raw: string, maxEncoded: number): string {
  if (maxEncoded <= 0) return '';
  if (encodeDescValue(raw).length <= maxEncoded) return raw;
  let low = 0;
  let high = raw.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encodeDescValue(raw.slice(0, mid)).length <= maxEncoded) low = mid;
    else high = mid - 1;
  }
  return raw.slice(0, low);
}

function packFields(fields: TokenField[], budget: number): string {
  const included: string[] = [];
  let left = budget;

  for (const field of fields) {
    if (field.value == null || field.value === '') continue;
    const separator = included.length ? 1 : 0;
    const keyPart = `${field.key}=`;
    const overhead = separator + keyPart.length;
    if (overhead >= left) continue;

    const raw = String(field.value);
    let encoded = field.encode === false ? raw : encodeDescValue(raw);

    if (encoded.length + overhead > left) {
      if (field.encode === false) continue; // 数字/枚举不能截断，整条丢
      const available = left - overhead;
      if (available < 1) continue;
      const clipped = clipToEncodedBudget(raw, available);
      if (!clipped) continue;
      encoded = encodeDescValue(clipped);
      if (encoded.length + overhead > left) continue;
    }

    included.push(keyPart + encoded);
    left -= overhead + encoded.length;
  }
  return included.join(';');
}

/**
 * 单行形态：`<$SEKAI:Type:desc:payload>`，总长不超过 maxLen。
 * 挤不下时先裁描述值，最后兜底返回一个只带 payload 的外壳。
 */
export function buildSingleLineToken(
  type: string,
  fields: TokenField[],
  payload: string,
  maxLen = MESSAGE_MAX_LENGTH,
): string {
  const prefix = `<$SEKAI:${type}:`;
  const suffix = `:${payload}>`;
  let budget = maxLen - prefix.length - suffix.length;

  // payload 自己就爆了（比如一长串 URL）：去掉描述，留一个合法外壳
  if (budget < 0) return (prefix + suffix).slice(0, maxLen);

  return prefix + packFields(fields, budget) + suffix;
}

/**
 * 多行形态：开标签独占一行，正文，`<&SEKAI>` 收尾（§3.2）。
 * `Code` 一般走这个形态；总长同样受 maxLen 约束，正文超了从尾部裁。
 */
export function buildMultiLineToken(
  type: string,
  fields: TokenField[],
  payload: string,
  maxLen = MESSAGE_MAX_LENGTH,
): string {
  const head = `<$SEKAI:${type}:`;
  const tailClose = '\n<&SEKAI>';
  // 开标签行 = head + desc + '>' + '\n'
  const fixed = head.length + 1 + 1 + tailClose.length;
  const budget = Math.max(0, maxLen - fixed);

  // 描述先按余量塞，剩下的才是正文
  const desc = packFields(fields, Math.max(0, budget - 1));
  const headLine = `${head}${desc}>\n`;
  const room = Math.max(0, maxLen - headLine.length - tailClose.length);
  const body = payload.length > room ? payload.slice(0, room) : payload;
  return `${headLine}${body}${tailClose}`;
}

/**
 * 插入面板用的常用文字色（不带 `#`，与 §4.1 描述值的写法一致）。
 * 这组是按深色底挑的，个别偏暗的会经亮度补光自动提亮。
 */
export const colorHexChoices = [
  'ff5555',
  'ffb86c',
  'f1fa8c',
  '50fa7b',
  '8be9fd',
  'bd93f9',
  'ff79c6',
  'ffffff',
] as const;

// --- 上层的三个动作 ------------------------------------------------------

/** `Format`：剧透 / 着色 / truecolor（§4.1）。正文有 `>` 时自动走 base64。 */
export function formatToken(
  text: string,
  options: { spoiler?: boolean; color?: string; preserve?: boolean } = {},
): string {
  const fields: TokenField[] = [];
  if (options.spoiler) fields.push({ key: 'spoiler', value: 'true', encode: false });
  if (options.color) fields.push({ key: 'color', value: options.color.replace(/^#/, ''), encode: false });
  if (options.preserve) fields.push({ key: 'preserve', value: 'true', encode: false });

  // 规范 §3.5：Raw 是默认，正文里出现会截断 token 的字符时才转 base64。
  // §4.1 建议 Format 一律 base64，但那会把内容撑大 1/3，在 256 字符预算里代价太高。
  if (needsBase64(text)) {
    fields.push({ key: 'enc', value: 'base64', encode: false });
    return buildSingleLineToken('Format', fields, encodeBase64Utf8(text));
  }
  return buildSingleLineToken('Format', fields, text);
}

/** `Code`：多行形态，`lang`/`name`/`lines`/`collapse` 都带上（§4.8）。 */
export function codeToken(
  code: string,
  options: { lang?: string; name?: string; lines?: string; collapse?: boolean } = {},
): string {
  const fields: TokenField[] = [
    { key: 'lang', value: options.lang, encode: false },
    { key: 'name', value: options.name },
    { key: 'lines', value: options.lines, encode: false },
    { key: 'collapse', value: options.collapse ? 'true' : undefined, encode: false },
  ];
  return buildMultiLineToken('Code', fields, code);
}

/** `Mention`（§4.7）。`all` 的 payload 可以留空。 */
export function mentionToken(
  type: 'user' | 'role' | 'ai' | 'all',
  id: string,
  display?: string,
): string {
  const fields: TokenField[] = [
    { key: 'type', value: type, encode: false },
    { key: 'display', value: display },
  ];
  return buildSingleLineToken('Mention', fields, id);
}

/** `Reply`（§4.5）：payload 是被引用消息的时间戳。 */
export function replyToken(timestamp: number): string {
  return buildSingleLineToken('Reply', [], String(Math.floor(timestamp)));
}

/** `Stamp`（§4.3）：库里的是编号，自定义的是 UUID + custom=true。 */
export function stampToken(id: string, custom = false): string {
  const fields: TokenField[] = custom ? [{ key: 'custom', value: 'true', encode: false }] : [];
  return buildSingleLineToken('Stamp', fields, id);
}

/** `Image`（§4.2）：payload 是资源 UUID；w/h 参与排版不能裁，name 是可选标签。 */
export function imageToken(
  id: string,
  opts: { w?: number; h?: number; name?: string } = {},
): string {
  const fields: TokenField[] = [];
  if (opts.w && opts.w > 0 && opts.h && opts.h > 0) {
    fields.push({ key: 'w', value: opts.w, encode: false });
    fields.push({ key: 'h', value: opts.h, encode: false });
  }
  if (opts.name) fields.push({ key: 'name', value: opts.name, encode: true });
  return buildSingleLineToken('Image', fields, id);
}

/** `Files`（§4.4）通用文件卡：type/name 可编码，size（kB）是数字不许裁半截。 */
export function fileToken(
  id: string,
  opts: { type: string; name: string; sizeKb?: number },
): string {
  const fields: TokenField[] = [
    { key: 'type', value: opts.type || 'application/octet-stream', encode: true },
    { key: 'name', value: opts.name, encode: true },
  ];
  if (opts.sizeKb != null && opts.sizeKb > 0) {
    fields.push({ key: 'size', value: opts.sizeKb, encode: false });
  }
  return buildSingleLineToken('Files', fields, id);
}

/**
 * `Files` 音乐变体：type → duration → title 的优先级与上游
 * ui-manager.js _generateFileMessage 一致；**不带 name**——和 title 是同一个
 * 文件名，CJK 编两遍会把 256 字符预算直接撑爆（上游注释原话）。
 * artist 留空：本端没有元数据提取，占位的 Unknown Artist 上游本来也会丢。
 */
export function musicToken(
  id: string,
  opts: { type: string; title: string; durationSec?: number },
): string {
  const fields: TokenField[] = [{ key: 'type', value: opts.type || 'audio/mpeg', encode: true }];
  if (opts.durationSec != null && Number.isFinite(opts.durationSec) && opts.durationSec > 0) {
    fields.push({ key: 'duration', value: Math.round(opts.durationSec), encode: false });
  }
  fields.push({ key: 'title', value: opts.title, encode: true });
  return buildSingleLineToken('Files', fields, id);
}
