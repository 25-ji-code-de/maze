/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 跨层共用的硬上限。单独成文件是为了不带任何依赖：
 * 渲染器与编辑器要在 node --test 里单测，不能顺着 import 链把 expo-sqlite 拖进来。
 */

/** 上游正文上限（backend/src/chat.ts 超过 256 字符直接拒收）。 */
export const MESSAGE_MAX_LENGTH = 256;
