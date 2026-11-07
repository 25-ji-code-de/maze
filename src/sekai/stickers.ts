/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 贴纸库（900+ 张，按角色分类）。数据来自上游的 autocomplete.json：
 *
 *   { "ick": { "好耶": "haoye", ... }, "emu": { ... }, ... }
 *                    ↑ 中文名（同时也是文件名）   ↑ 拼音（搜索用）
 *
 * 线上格式是 `[分类_中文名]`，比如 `[ick_好耶]` → stickers/ick/好耶.png。
 * 上游 ui-sticker-service.js 就是按第一个下划线切分的，这里保持一致——
 * 分错一次就等于发了一张不存在的图。
 */

export const STICKER_DIR = 'https://sticker.nightcord.de5.net/stickers';
const INDEX_URLS = [
  'https://sticker.nightcord.de5.net/autocomplete.json',
  // 上游还有一个网关兜底，CDN 出问题时能用
  'https://api.nightcord.de5.net/sekai/stickers/autocomplete.json',
];

/** 分类的中文名。与上游 ui-autocomplete.js 的 getCategoryLabel 逐条一致。 */
export const CATEGORY_LABELS: Record<string, string> = {
  ick: '星乃一歌',
  saki: '天马咲希',
  hnm: '望月穗波',
  shiho: '日野森志步',
  mnr: '花里实乃理',
  hrk: '桐谷遥',
  airi: '桃井爱莉',
  szk: '日野森雫',
  khn: '小豆泽心羽',
  an: '白石杏',
  akt: '东云彰人',
  toya: '青柳冬弥',
  tks: '天马司',
  emu: '凤笑梦',
  nene: '草薙宁宁',
  rui: '神代类',
  knd: '宵崎奏',
  mfy: '朝比奈真冬',
  ena: '东云绘名',
  mzk: '晓山瑞希',
  miku: '初音未来',
  rin: '镜音铃',
  len: '镜音连',
  luka: '巡音流歌',
  meiko: 'MEIKO',
  kaito: 'KAITO',
  text: '文字',
};

/** 展示顺序：先四组主角，再虚拟歌手，最后文字贴纸（与上游一致）。 */
export const CATEGORY_ORDER = [
  'ick', 'saki', 'hnm', 'shiho',
  'mnr', 'hrk', 'airi', 'szk',
  'khn', 'an', 'akt', 'toya',
  'tks', 'emu', 'nene', 'rui',
  'knd', 'mfy', 'ena', 'mzk',
  'miku', 'rin', 'len', 'luka', 'meiko', 'kaito',
  'text',
] as const;

export type Sticker = {
  /** 中文名，同时也是文件名 */
  label: string;
  /** 拼音，搜索用 */
  pinyin: string;
  category: string;
  /** 线上写法 `分类_中文名` */
  code: string;
  url: string;
  /** 中文名 + 拼音，统一小写，用于搜索 */
  searchKey: string;
};

export type StickerIndex = {
  all: Sticker[];
  byCategory: Map<string, Sticker[]>;
  /** 分类按展示顺序排好；未在 CATEGORY_ORDER 里的排最后 */
  categories: string[];
};

export function stickerUrl(category: string, label: string): string {
  return `${STICKER_DIR}/${category}/${encodeURIComponent(label)}.png`;
}

/** 原始 JSON → 索引。抽成纯函数是为了能单测（不联网）。 */
export function buildIndex(raw: unknown): StickerIndex {
  const all: Sticker[] = [];
  const byCategory = new Map<string, Sticker[]>();

  if (raw && typeof raw === 'object') {
    for (const [category, items] of Object.entries(raw as Record<string, unknown>)) {
      if (!items || typeof items !== 'object') continue;
      const bucket: Sticker[] = [];
      for (const [label, pinyin] of Object.entries(items as Record<string, unknown>)) {
        if (typeof pinyin !== 'string') continue;
        const sticker: Sticker = {
          label,
          pinyin,
          category,
          code: `${category}_${label}`,
          url: stickerUrl(category, label),
          searchKey: (label + pinyin).toLowerCase(),
        };
        bucket.push(sticker);
        all.push(sticker);
      }
      if (bucket.length) byCategory.set(category, bucket);
    }
  }

  const rank = (category: string) => {
    const index = (CATEGORY_ORDER as readonly string[]).indexOf(category);
    return index === -1 ? CATEGORY_ORDER.length : index;
  };
  const categories = [...byCategory.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

  return { all, byCategory, categories };
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category.replaceAll('_', ' ');
}

/**
 * 搜索：`ick_好` 这种带下划线的先按分类收窄，其余按「中文名 + 拼音」模糊匹配。
 * 与上游 showStickerList 的规则一致（带下划线最多 500 条，不带最多 100 条）。
 */
export function searchStickers(index: StickerIndex, query: string): Sticker[] {
  const lower = query.toLowerCase();
  const underscore = lower.indexOf('_');

  if (underscore !== -1) {
    const category = lower.slice(0, underscore);
    const term = lower.slice(underscore + 1);
    return index.all
      .filter((sticker) => {
        if (sticker.category.toLowerCase() !== category) return false;
        if (!term) return true;
        return sticker.searchKey.includes(term) || sticker.label.includes(term);
      })
      .slice(0, 500);
  }

  if (!lower) return index.all.slice(0, 100);
  return index.all.filter((sticker) => sticker.searchKey.includes(lower)).slice(0, 100);
}

/**
 * 判断一段 `[...]` 里的内容是不是贴纸，并给出地址。
 *
 * - 带下划线：第一个 `_` 前是分类，后面是文件名（上游就是这么切的，不按后缀猜）；
 * - 不带下划线：需要在索引里真的存在这个中文名，否则不动——
 *   不然正文里任何 `[备注]` 都会被当成图去请求一次。
 *
 * @returns null 表示「不是贴纸」，调用方按普通文字渲染
 */
export function resolveBracket(name: string, index: StickerIndex): Sticker | null {
  const raw = name.trim();
  if (!raw) return null;

  // 先认扁平编号 `stampNNNN` / `stamp_NNNN`：这是**表情库**的写法（规范 §7.1 的 v1 对应项），
  // 整体就是一个编号，不能按「分类_文件」拆开——拆了会去找 stickers/stamp/0064.png 这种不存在的路径。
  const flat = /^(stamp)[_-]?(\d+)$/i.exec(raw);
  if (flat) {
    const stampName = `stamp${flat[2]}`.toLowerCase();
    return {
      label: stampName,
      pinyin: '',
      category: '',
      code: raw,
      url: `${STICKER_DIR}/${stampName}.png`,
      searchKey: stampName,
    };
  }

  const underscore = raw.indexOf('_');
  if (underscore > 0) {
    const category = raw.slice(0, underscore);
    const label = raw.slice(underscore + 1);
    if (!label) return null;
    const known = index.byCategory.get(category);
    if (!known) return null;
    return (
      known.find((sticker) => sticker.label === label) ?? {
        label,
        pinyin: '',
        category,
        code: raw,
        url: stickerUrl(category, label),
        searchKey: label.toLowerCase(),
      }
    );
  }

  return index.all.find((sticker) => sticker.label === raw) ?? null;
}

// --- 运行时缓存 ---------------------------------------------------------

let cache: StickerIndex | null = null;
let inflight: Promise<StickerIndex> | null = null;

/** 渲染时同步取；还没加载就返回空索引（此时 `[...]` 按普通文字显示）。 */
export function peekIndex(): StickerIndex {
  return cache ?? buildIndex(null);
}

export function isLoaded(): boolean {
  return cache !== null;
}

export async function loadStickerIndex(): Promise<StickerIndex> {
  if (cache) return cache;
  if (inflight) return inflight;

  inflight = (async () => {
    for (const url of INDEX_URLS) {
      try {
        const response = await fetch(url);
        if (!response.ok) continue;
        const built = buildIndex(await response.json());
        if (built.all.length) {
          cache = built;
          return built;
        }
      } catch {
        // 换下一个源；两个都挂就返回空索引，界面退化成「不显示贴纸图」
      }
    }
    cache = buildIndex(null);
    return cache;
  })().finally(() => {
    inflight = null;
  });

  return inflight;
}
