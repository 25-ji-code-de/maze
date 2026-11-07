/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 行内 markdown 的单遍扫描器。
 *
 * 上游 renderText 是一串正则依次替换（引用块 → 行内码 → 粗体 → 斜体 → 删除线 →
 * 剧透 → 链接 → 换行），顺序本身就是语义：行内码先吃掉内容，里面的 `**` 就不会
 * 再被当成粗体。正则链的麻烦在于「后一条会动到前一条的产物」——这里换成一次
 * 从左到右的扫描，优先级写在 matchAt 里，产出 AST，不依赖替换顺序。
 *
 * 支持（与上游一致）：引用块 `> `、行内码 `` ` ``、粗体 `**`、斜体 `*`、
 * 删除线 `~~`、剧透 `||`、裸 URL 自动链接、换行。不支持嵌套同类标记。
 */

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'link'; value: string }
  | { type: 'break' }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'italic'; children: InlineNode[] }
  | { type: 'strike'; children: InlineNode[] }
  | { type: 'spoiler'; children: InlineNode[] };

export type BlockNode = InlineNode | { type: 'quote'; children: InlineNode[] };

/** 嵌套太深没有意义，纯粹防构造出来的病态输入。 */
const MAX_DEPTH = 4;

type Delimiter = { open: string; type: 'bold' | 'italic' | 'strike' | 'spoiler' };

/** 顺序即优先级：先试长的，再试短的，`*` 放最后免得把 `**` 抢走。 */
const DELIMITERS: Delimiter[] = [
  { open: '**', type: 'bold' },
  { open: '~~', type: 'strike' },
  { open: '||', type: 'spoiler' },
  { open: '*', type: 'italic' },
];

const URL_START = /^(https?:\/\/)/i;
/**
 * URL 到空白或这些字符为止。比上游的 `[^\s<]+` 多停了几个中文收尾标点——
 * 上游会把「（https://a.b/c）」里的右括号一起吃进链接，点开就是坏链。
 */
const URL_STOP = /[\s<>"）】》。，、！？]/;
/** 紧贴 URL 尾巴的英文标点也算句读，不属于地址。 */
const URL_TRAILING = /[.,;:!?)\]}]+$/;

function readUrl(text: string, start: number): string {
  let end = start;
  while (end < text.length && !URL_STOP.test(text[end])) end += 1;
  return text.slice(start, end).replace(URL_TRAILING, '');
}

function nextCloser(text: string, from: number, token: string): number {
  return text.indexOf(token, from);
}

function parseInline(text: string, depth: number): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buffer = '';
  let index = 0;

  const flush = () => {
    if (buffer) {
      nodes.push({ type: 'text', value: buffer });
      buffer = '';
    }
  };

  while (index < text.length) {
    const character = text[index];

    if (character === '`') {
      const close = nextCloser(text, index + 1, '`');
      if (close > index + 1) {
        flush();
        // 行内码里一律不再解析：这是上游「先替换 code」带来的效果
        nodes.push({ type: 'code', value: text.slice(index + 1, close) });
        index = close + 1;
        continue;
      }
    }

    if (character === '\n') {
      flush();
      nodes.push({ type: 'break' });
      index += 1;
      continue;
    }

    if (depth < MAX_DEPTH) {
      let matched = false;
      for (const delimiter of DELIMITERS) {
        if (!text.startsWith(delimiter.open, index)) continue;
        const from = index + delimiter.open.length;
        // 内容不能为空，也不能跨过同类标记（不支持同种嵌套）
        const close = nextCloser(text, from, delimiter.open);
        if (close <= from) continue;
        flush();
        nodes.push({
          type: delimiter.type,
          children: parseInline(text.slice(from, close), depth + 1),
        });
        index = close + delimiter.open.length;
        matched = true;
        break;
      }
      if (matched) continue;
    }

    if ((character === 'h' || character === 'H') && URL_START.test(text.slice(index))) {
      // 只认词首的 URL：前面紧贴字母数字时按普通文字处理
      const previous = index > 0 ? text[index - 1] : '';
      if (!previous || /[\s(（[【"'，。]/.test(previous)) {
        const url = readUrl(text, index);
        if (url.length > 'https://'.length) {
          flush();
          nodes.push({ type: 'link', value: url });
          index += url.length;
          continue;
        }
      }
    }

    buffer += character;
    index += 1;
  }

  flush();
  return nodes;
}

/** 把行内 AST 压回纯文本，遮剧透时按它的长度铺色块。 */
export function plainTextOf(nodes: BlockNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'code' || node.type === 'link') out += node.value;
    else if (node.type === 'break') out += ' ';
    else out += plainTextOf(node.children);
  }
  return out;
}

const QUOTE = /^>\s+(.*)$/;

/**
 * 整段文本 → 块级 AST。引用块按行判定（上游也是按行 `^>\s+`）。
 */
export function parseMarkdown(text: string): BlockNode[] {
  const blocks: BlockNode[] = [];
  if (!text) return blocks;

  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const quote = QUOTE.exec(line);
    if (quote) {
      blocks.push({ type: 'quote', children: parseInline(quote[1], 0) });
    } else {
      const inline = parseInline(line, 0);
      if (inline.length) blocks.push(...inline);
    }
    // 上游把引用块渲染成块级 <blockquote> 并吃掉紧随的换行；RN 里引用只能行内表示，
    // 所以这里反过来：引用块后面补一个换行，否则引用会和下一行粘在一起。
    const nextIsQuote = index + 1 < lines.length && QUOTE.test(lines[index + 1]);
    if (index + 1 < lines.length && !nextIsQuote) {
      blocks.push({ type: 'break' });
    }
  }
  return blocks;
}
