/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { parsePersonaMessage } from './personas.ts';
import { base64DecodeUtf8, V2_TYPE_SOURCE } from './tokenize.ts';

export type ReplyMessage = { sender: string; body: string };

/** 对齐 nightcord/ui-manager.js 的 extractPlainTextForReply；通知摘要的占位符规则不适用于引用。 */
export function extractPlainTextForReply(text: string): string {
  let plain = text.replace(
    new RegExp(`<\\$SEKAI:${V2_TYPE_SOURCE}:[^\\n>]*>\\r?\\n[\\s\\S]*?^<&SEKAI>\\s*$`, 'gm'),
    '',
  );

  plain = plain.replace(/<\$SEKAI:Format:([^>]*):([^>]*)>/gi, (_, desc: string, payload: string) => {
    if (/enc=base64/i.test(desc)) {
      // 上游 atob 遇到非法 Base64 会保留原文；本地分词器的解码器更宽松，先校验形状。
      const compact = payload.replace(/\s+/g, '');
      if (/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/.test(compact)) {
        try {
          return base64DecodeUtf8(compact);
        } catch { /* 与上游一致，解码失败保留 payload。 */ }
      }
    }
    return payload || '';
  });

  plain = plain.replace(/<\$SEKAI:Mention:([^>:\r\n]*):([^>\r\n]*)>/gi, (_, desc: string, payload: string) => {
    if (/(?:^|;)type=all(?:;|$)/i.test(desc)) return '@everyone';
    const display = /(?:^|;)display=([^;]*)/.exec(desc);
    if (display) {
      try { return '@' + decodeURIComponent(display[1].replace(/\+/g, '%20')); }
      catch { return '@' + display[1]; }
    }
    return payload ? '@' + payload : '';
  });

  // 回复、媒体等其他 token 不进入预览；Type 形状与渲染器共用，畸形标记仍按原文显示。
  plain = plain.replace(new RegExp(`<\\$SEKAI:${V2_TYPE_SOURCE}:[^>\\n]*>`, 'g'), '');
  plain = plain.replace(/\[re:[^\]]+\]/g, '');
  plain = plain.replace(/\[(color|truecolor):([^|\]]+)\|([^\]]+)\]/g, '$3');
  plain = plain.replace(/\[img:[^|\]]+\|([^\]]+)\]/g, '$1');
  plain = plain.replace(/\[link:[^|\]]+\|([^\]]+)\]/g, '$1');
  plain = plain.replace(/\[(\w+):([^\]]+)\]/g, '');

  plain = plain.replace(/\*\*(.+?)\*\*/g, '$1');
  plain = plain.replace(/\*(.+?)\*/g, '$1');
  plain = plain.replace(/~~(.+?)~~/g, '$1');
  plain = plain.replace(/\|\|(.+?)\|\|/g, '$1');
  plain = plain.replace(/`(.+?)`/g, '$1');
  plain = plain.replace(/^>\s+/gm, '');
  return plain.trim();
}

/** 对齐 lookupReplyMeta + renderReplyV2：正文最多 50 字符，空正文只显示作者。 */
export function replyPreview(target: ReplyMessage | undefined): string {
  if (!target) return '回复消息';

  // 网页端在接收时就已归一 AI 人设；Maze 原样存储，在预览显示时补同一层归一。
  const persona = parsePersonaMessage(target.body);
  const name = persona?.persona ?? target.sender;
  const plain = extractPlainTextForReply(persona?.text ?? target.body);
  const preview = (plain.length > 50 ? plain.slice(0, 50) + '...' : plain).replace(/\n/g, ' ');
  if (name && preview) return `${name}: ${preview}`;
  return preview || name || '回复消息';
}
