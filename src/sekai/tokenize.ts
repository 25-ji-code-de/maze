/*
 * Nightcord Relay - 第三方客户端（Expo）SEKAI 分词器移植
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 移植自网页端 sekai-renderer.js 的 tokenizeDual / tokenizeV2 / tokenizeV1。
 * 那段代码是纯字符串扫描，不依赖 DOM —— 这里只把 atob/TextDecoder 换掉，
 * 其余逐行保持等价，以免同一段正文在两端分词结果不同。
 *
 * 渲染层（renderSekaiTokenV2 起）依赖 document，未移植，见 render.tsx。
 */

export type TextToken = { type: 'text'; content: string };

export type SekaiToken = {
  type: 'sekai';
  version: 1 | 2;
  sekaiType: string;
  rawType: string;
  data: string;
  payload: string;
  metadata: string[];
  desc: Record<string, string>;
  raw: string;
};

export type Token = TextToken | SekaiToken;

export type TokenizeOptions = {
  maxTokensPerMessage?: number;
  maxPayloadBytes?: number;
};

/** 规范 §3.3：`ALPHA *(ALPHA / DIGIT / "-")`，与网页端同一份来源。 */
export const V2_TYPE_SOURCE = '[A-Za-z][A-Za-z0-9-]*';

const V2_TYPE_ANCHORED = new RegExp(`^(${V2_TYPE_SOURCE})`);
const V1_PATTERN = /\[(\w+):([^\]]+)\]/g;
const OPEN = '<$SEKAI:';
const CLOSE_MULTI = '<&SEKAI>';

const DEFAULT_MAX_TOKENS = 50;
const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(input: string): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of input.replace(/\s+/g, '')) {
    if (ch === '=') break;
    const value = B64_ALPHABET.indexOf(ch);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/** 替换掉 TextDecoder，行为等价（非法序列出 U+FFFD）。 */
function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      continue;
    }
    let extra = 0;
    let cp = 0;
    if ((b & 0xe0) === 0xc0) {
      cp = b & 0x1f;
      extra = 1;
    } else if ((b & 0xf0) === 0xe0) {
      cp = b & 0x0f;
      extra = 2;
    } else if ((b & 0xf8) === 0xf0) {
      cp = b & 0x07;
      extra = 3;
    } else {
      out += '\uFFFD';
      continue;
    }
    for (let k = 0; k < extra; k++) {
      const next = bytes[i];
      if (next === undefined || (next & 0xc0) !== 0x80) {
        cp = 0xfffd;
        break;
      }
      cp = (cp << 6) | (next & 0x3f);
      i++;
    }
    out += String.fromCodePoint(cp);
  }
  return out;
}

export function base64DecodeUtf8(b64: string): string {
  return utf8Decode(decodeBase64(b64));
}

function percentDecode(str: string): string {
  if (!str) return '';
  try {
    return decodeURIComponent(String(str).replace(/\+/g, '%20'));
  } catch {
    return String(str).replace(/\+/g, ' ');
  }
}

export function parseDescriptions(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const pair of raw.split(';')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const key = pair.slice(0, eq).trim();
    if (!key) continue;
    out[key] = percentDecode(pair.slice(eq + 1));
  }
  return out;
}

function decodePayload(payload: string, enc: string | undefined): string {
  if (!enc) return payload;
  if (String(enc).toLowerCase() === 'base64') return base64DecodeUtf8(payload);
  return payload;
}

type ParseResult = { token: SekaiToken; endIndex: number };

function parseV2TokenAt(
  text: string,
  headerStart: number,
  absoluteStart: number,
  maxPayloadBytes: number,
): ParseResult | null {
  const typeMatch = text.slice(headerStart).match(V2_TYPE_ANCHORED);
  if (!typeMatch) return null;
  const rawType = typeMatch[1];
  let cursor = headerStart + rawType.length;

  if (text[cursor] !== ':') return null;
  cursor++;

  let descEnd = cursor;
  let foundPayloadSep = false;
  let foundMultiOpen = false;

  while (descEnd < text.length) {
    const ch = text[descEnd];
    if (ch === '>') {
      foundMultiOpen = true;
      break;
    }
    if (ch === ':') {
      foundPayloadSep = true;
      break;
    }
    if (ch === '\n' || ch === '\r') return null;
    descEnd++;
  }

  if (!foundPayloadSep && !foundMultiOpen) return null;

  const desc = parseDescriptions(text.slice(cursor, descEnd));

  let payload = '';
  let endIndex = -1;
  let raw: string;

  if (foundMultiOpen) {
    const openTagEnd = descEnd + 1;
    const lineEnd = text.indexOf('\n', openTagEnd);
    if (lineEnd === -1) return null;
    if (text.slice(openTagEnd, lineEnd).trim() !== '') return null;

    const bodyStart = lineEnd + 1;
    let searchFrom = bodyStart;
    let closePos = -1;
    while (searchFrom <= text.length) {
      const nextNl = text.indexOf('\n', searchFrom);
      const line = nextNl === -1 ? text.slice(searchFrom) : text.slice(searchFrom, nextNl);
      if (line.trim() === CLOSE_MULTI) {
        closePos = searchFrom;
        endIndex = nextNl === -1 ? text.length : nextNl + 1;
        payload = text.slice(bodyStart, closePos);
        if (payload.endsWith('\n')) payload = payload.slice(0, -1);
        if (payload.endsWith('\r')) payload = payload.slice(0, -1);
        break;
      }
      if (nextNl === -1) break;
      searchFrom = nextNl + 1;
    }
    if (closePos === -1) return null;
    raw = text.slice(absoluteStart, endIndex);
  } else {
    const payloadStart = descEnd + 1;
    let payloadEnd = payloadStart;
    while (payloadEnd < text.length) {
      if (text[payloadEnd] === '>') break;
      if (text[payloadEnd] === '\n' || text[payloadEnd] === '\r') return null;
      payloadEnd++;
    }
    if (payloadEnd >= text.length || text[payloadEnd] !== '>') return null;
    payload = text.slice(payloadStart, payloadEnd);
    endIndex = payloadEnd + 1;
    raw = text.slice(absoluteStart, endIndex);
  }

  if (payload.length > maxPayloadBytes) return null;

  const decoded = decodePayload(payload, desc.enc);

  return {
    token: {
      type: 'sekai',
      version: 2,
      sekaiType: rawType.toLowerCase(),
      rawType,
      data: decoded,
      payload: decoded,
      metadata: [],
      desc,
      raw,
    },
    endIndex,
  };
}

export function tokenizeV2(text: string, options: TokenizeOptions = {}): Token[] {
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const tokens: Token[] = [];
  let i = 0;

  while (i < text.length) {
    const start = text.indexOf(OPEN, i);
    if (start === -1) {
      if (i < text.length) tokens.push({ type: 'text', content: text.slice(i) });
      break;
    }
    if (start > i) tokens.push({ type: 'text', content: text.slice(i, start) });

    const headerStart = start + OPEN.length;
    const parsed = parseV2TokenAt(text, headerStart, start, maxPayloadBytes);
    if (!parsed) {
      // 畸形 token 按规范 §10.1 当纯文本
      tokens.push({ type: 'text', content: OPEN });
      i = headerStart;
      continue;
    }
    tokens.push(parsed.token);
    i = parsed.endIndex;
  }

  return tokens;
}

export function tokenizeV1(text: string): Token[] {
  if (!text) return [];
  const tokens: Token[] = [];
  let lastIndex = 0;
  V1_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = V1_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', content: text.slice(lastIndex, match.index) });
    }
    const [mainData, ...metadata] = match[2].split('|');
    tokens.push({
      type: 'sekai',
      version: 1,
      sekaiType: match[1].toLowerCase(),
      rawType: match[1],
      data: mainData,
      payload: mainData,
      metadata,
      desc: {},
      raw: match[0],
    });
    lastIndex = V1_PATTERN.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', content: text.slice(lastIndex) });
  }

  return tokens;
}

/** 与网页端 tokenizeDual 等价：先 v2，再在残余文本上跑 v1。 */
export function tokenize(text: string, options: TokenizeOptions = {}): Token[] {
  const maxTokens = options.maxTokensPerMessage ?? DEFAULT_MAX_TOKENS;
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const result: Token[] = [];
  let count = 0;

  for (const part of tokenizeV2(text, { maxPayloadBytes })) {
    if (part.type !== 'sekai') {
      for (const v1 of tokenizeV1(part.content)) {
        if (v1.type !== 'sekai') {
          if (v1.content) result.push(v1);
          continue;
        }
        if (count >= maxTokens) {
          result.push({ type: 'text', content: v1.raw });
          continue;
        }
        result.push(v1);
        count++;
      }
      continue;
    }
    if (count >= maxTokens) {
      result.push({ type: 'text', content: part.raw });
      continue;
    }
    result.push(part);
    count++;
  }

  return result;
}

const PLACEHOLDERS: Record<string, string> = {
  // v2
  image: '[图片]',
  files: '[文件]',
  stamp: '[贴纸]',
  embed: '[链接]',
  reply: '',
  // signal 是保留字：渲染器按 §10.2 原样显示，摘要也跟着原样留，别悄悄吞掉
  // v1（同义名）
  img: '[图片]',
  file: '[文件]',
  sticker: '[贴纸]',
  link: '[链接]',
  audio: '[音频]',
  music: '[音频]',
  re: '',
};

/** 正文在 payload 里、需要原样保留的类型。 */
const TEXTUAL = new Set(['format', 'code', 'color', 'truecolor']);

/**
 * 把一条消息压成适合进通知栏的纯文本。
 * 未知类型沿用「原样显示」，与渲染器 §10.2 一致。
 */
export function toPlainText(text: string, maxLength = 120): string {
  const parts: string[] = [];
  for (const token of tokenize(text)) {
    if (token.type === 'text') {
      parts.push(token.content);
      continue;
    }
    if (TEXTUAL.has(token.sekaiType)) {
      parts.push(token.payload);
      continue;
    }
    const placeholder = PLACEHOLDERS[token.sekaiType];
    if (placeholder !== undefined) {
      parts.push(placeholder);
    } else if (token.sekaiType === 'mention') {
      parts.push(token.desc.display || token.payload);
    } else {
      parts.push(token.raw);
    }
  }
  const flat = parts.join('').replace(/\s+/g, ' ').trim();
  return flat.length > maxLength ? `${flat.slice(0, maxLength - 1)}…` : flat;
}
