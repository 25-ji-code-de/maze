/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * AI 人设的「代发」显示，对齐上游 nightcord-mgr.js:249-268。
 *
 * 协议事实：AI 的回复是**人类自己的消息**，正文带 `[Nako]` 前缀（见 docs/QUIRKS.md Q1）。
 * 网页端在收到消息时把这个前缀认出来，把作者改写成人设名、正文去掉前缀，
 * 再把真正发消息的人塞进 `sender`，于是渲染成「Nako　由 X 转发」。
 *
 * Maze 不在协议层做任何归属推断：库里照原样存人类发的原文，
 * 只在渲染时按同一套名单做这层「显示归一」，与上游保持一致的观感。
 * 注意上游代码里的措辞是「转发」不是「代发」，这里跟随代码。
 */

/** 与上游 ai-config.js 的 AI_PERSONAS 逐条一致（顺序也一致）。 */
export const AI_PERSONAS = ['Nako', 'Asagi', 'Miku', '汤川唯'] as const;

export type PersonaMessage = {
  /** 人设显示名，如 `Nako` */
  persona: string;
  /** 去掉 `[人设]` 前缀后的正文 */
  text: string;
};

/**
 * 识别 `[人设名]正文`。
 *
 * @returns 命中人设名单才返回；否则 null（按普通消息渲染）
 */
export function parsePersonaMessage(body: string): PersonaMessage | null {
  if (!body || body[0] !== '[') return null;
  const close = body.indexOf(']');
  if (close <= 1) return null;

  const name = body.slice(1, close);
  const matched = AI_PERSONAS.find((persona) => persona === name);
  if (!matched) return null;

  // 前缀后面可能紧跟空格/换行，去掉它们；但保留正文里的其余空白
  const text = body.slice(close + 1).replace(/^[ \t\r\n]+/, '');
  return { persona: matched, text };
}

/**
 * 「由 X 转发」的小标记文案。上游是 `由 ${sender.displayName} 转发`。
 */
export function forwardBadge(sender: string): string {
  return `由 ${sender} 转发`;
}
