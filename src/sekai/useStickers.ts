/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 贴纸索引的 React 绑定。索引是异步拉的，加载完要触发一次重渲染，
 * 否则已经显示成 `[分类_名字]` 的文字要等下一次渲染才变成图。
 */

import { useEffect, useState } from 'react';
import { type StickerIndex, isLoaded, loadStickerIndex, peekIndex } from './stickers';

export function useStickerIndex(): StickerIndex {
  const [index, setIndex] = useState<StickerIndex>(() => peekIndex());

  useEffect(() => {
    if (isLoaded()) return;
    let cancelled = false;
    void loadStickerIndex().then((loaded) => {
      if (!cancelled) setIndex(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return index;
}
