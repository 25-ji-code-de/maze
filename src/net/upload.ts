/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * SEKAI v2 上传客户端（对齐上游 file-upload-service.js 的 direct 路径）：
 *
 *   POST {storage}/v2/upload/init → multipart POST upload.url → POST {storage}/v2/upload/complete
 *
 * 与上游的差异（都是移动端的边界，不是协议变化）：
 *   - 只做单次 direct（≤800 MiB 的网关上限）；multipart 大文件移动端用不到，不做
 *   - 匿名上限 512 MiB 与上游一致；超过要 SEKAI Pass token，但原生层刻意不把
 *     access token 暴露给 JS（凭据只活在 Kotlin），所以超限直接报错，不发注定 401 的请求
 *   - 进度沿用上游的「谎报」策略：传输段只显示 0–92%，服务端收尾时慢慢爬到 99%，
 *     complete 成功才跳 100%——过早显示 100% 会让用户在对象还没落库时就发送
 *
 * 上传完成后拿 uuid 去 compose.ts 拼 $SEKAI:Image / $SEKAI:Files token。
 */

export const STORAGE_BASE = 'https://storage.nightcord.de5.net';
/** 匿名上传上限（与 storage-worker 对齐）；超限需要 SEKAI Pass，本端暂不支持。 */
export const ANON_MAX_UPLOAD_BYTES = 536870912;
/** 单次 direct 网关上限；再大要走 multipart（本端不做）。 */
export const DIRECT_UPLOAD_MAX_BYTES = 838860800;

export type UploadKind = 'image' | 'file' | 'music';

export type UploadItem = {
  /** 本地文件 URI（picker 给的 file:// / content://，FormData 认它） */
  uri: string;
  name: string;
  /** MIME 类型 */
  type: string;
  size: number;
  kind: UploadKind;
  /** 图片才有；init 会带上，渲染端靠它排版 */
  w?: number;
  h?: number;
};

export type UploadResult = {
  uuid: string;
  kind: string;
  /** v2 complete 返回的就是 kB（上游同款约定）；缺省时由 bytes 折算 */
  sizeKb: number;
  type: string;
  name: string;
};

type InitResponse = {
  upload?: { url?: string; method?: string; fields?: Record<string, string> };
  complete_token?: string;
  uuid?: string;
};

/**
 * 网关传输通道：由平台层注入 expo-file-system 的原生 multipart 上传，
 * 测试注入 fake。不能直接 import expo-file-system——它在模块加载时就
 * requireNativeModule，node 测试里会当场炸（同 voice/adapter 的处理）。
 *
 * 实现方必须给错误对象挂 `status`（网络层失败为 0），供重试判定用。
 */
export type GatewaySender = (
  url: string,
  method: string,
  fields: Record<string, string>,
  item: UploadItem,
  onBytes: (ratio: number) => void,
) => Promise<void>;

let gatewaySender: GatewaySender | null = null;

export function setGatewaySender(sender: GatewaySender | null): void {
  gatewaySender = sender;
}

/** 传输段进度的显示上限；剩下的留给服务端收尾的爬升。 */
const TRANSFER_CAP = 92;

function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object' && 'error' in body && typeof (body as { error?: unknown }).error === 'string') {
    return (body as { error: string }).error;
  }
  return `Upload failed: ${status}`;
}

async function jsonPost(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${STORAGE_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    /* 非 JSON 响应走 status 报错 */
  }
  if (__DEV__) console.log('[upload]', path, response.status, JSON.stringify(parsed ?? '').slice(0, 300));
  if (!response.ok) throw new Error(errorMessage(parsed, response.status));
  return parsed;
}

/**
 * multipart POST 到网关（实现在 upload-gateway.ts，经 setGatewaySender 注入）。
 * 进度只覆盖「字节离开本机」这一段（0–92%）；之后的爬升由 uploadFile 驱动。
 * 失败时错误对象带 status（网络层失败为 0），供上层判断是否值得重试。
 */
async function gatewayUpload(
  url: string,
  method: string,
  fields: Record<string, string>,
  item: UploadItem,
  onBytes: (ratio: number) => void,
): Promise<void> {
  if (!gatewaySender) throw new Error('上传通道未接线（setGatewaySender）');
  if (__DEV__) console.log('[upload] 网关 POST', item.name, item.size, item.type, item.uri.slice(0, 60));
  await gatewaySender(url, method, fields, item, onBytes);
  if (__DEV__) console.log('[upload] 网关 OK');
}

/** 网关瞬态故障（源站 5xx / 网络层）值得重试；4xx 是策略拒绝，重试无意义。 */
function isTransientGatewayError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = (error as Error & { status?: number }).status;
  if (typeof status !== 'number') return false;
  return status === 0 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 上传一个本地文件。onProgress 收 0–100 的整数（上游同款谎报策略）。
 */
export async function uploadFile(
  item: UploadItem,
  onProgress?: (percent: number) => void,
): Promise<UploadResult> {
  const size = item.size;
  if (!(size > 0)) throw new Error('无法读取文件大小，取消上传');
  if (size > DIRECT_UPLOAD_MAX_BYTES) {
    throw new Error('文件超过 800 MiB，暂不支持上传');
  }
  if (size > ANON_MAX_UPLOAD_BYTES) {
    throw new Error('文件超过 512 MiB，需要 SEKAI Pass 登录后才能上传（移动端暂未支持）');
  }

  let shown = -1;
  const emit = (percent: number) => {
    const value = Math.max(0, Math.min(100, Math.floor(percent)));
    if (value === shown && value < 100) return;
    shown = value;
    onProgress?.(value);
  };

  const init = (await jsonPost('/v2/upload/init', {
    name: item.name,
    type: item.type || 'application/octet-stream',
    size,
    kind: item.kind,
    ...(item.w && item.w > 0 ? { w: item.w } : {}),
    ...(item.h && item.h > 0 ? { h: item.h } : {}),
  })) as InitResponse;

  const uploadUrl = init.upload?.url;
  const completeToken = init.complete_token;
  if (!uploadUrl || !completeToken) throw new Error('上传初始化响应不完整');

  // 传输段只到 92%；complete 等待期间慢慢爬到 99%，成功才跳 100%
  let crawlTimer: ReturnType<typeof setInterval> | null = null;
  let crawlValue = 0;
  const startCrawl = () => {
    if (crawlTimer) return;
    crawlValue = Math.max(crawlValue, TRANSFER_CAP);
    emit(crawlValue);
    crawlTimer = setInterval(() => {
      if (crawlValue >= 99) return;
      const step = Math.max(0.25, (99 - crawlValue) * 0.07);
      crawlValue = Math.min(99, crawlValue + step);
      emit(crawlValue);
    }, 300);
  };
  const stopCrawl = () => {
    if (crawlTimer) clearInterval(crawlTimer);
    crawlTimer = null;
  };

  try {
    // 网关（upload.*）与 init/complete（storage.*）不同源，历史上单独抽风过
    // （2026-11-13 源站降级：522/520/525 连发）。同一条签名 POST 在 policy
    // 过期前可安全重发（同 key 覆盖写），瞬态错误退避后最多再试两次。
    let gatewayError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(1500 * attempt);
      try {
        await gatewayUpload(uploadUrl, init.upload?.method || 'POST', init.upload?.fields ?? {}, item, (ratio) => {
          crawlValue = Math.max(crawlValue, ratio * TRANSFER_CAP);
          emit(crawlValue);
        });
        gatewayError = null;
        break;
      } catch (error) {
        gatewayError = error;
        if (!isTransientGatewayError(error)) throw error;
        if (__DEV__) console.log('[upload] 网关瞬态失败，重试', attempt + 1, String(error));
      }
    }
    if (gatewayError) throw gatewayError;
    // 网关不保证发最终 progress 事件，传输结束后一律进入爬升段
    startCrawl();

    const result = (await jsonPost('/v2/upload/complete', { token: completeToken })) as {
      uuid?: string;
      key?: string;
      kind?: string;
      /** v2 约定：kB */
      size?: number;
      type?: string;
      name?: string;
    };
    emit(100);
    const uuid = String(result.uuid ?? result.key ?? init.uuid ?? '');
    if (!uuid) throw new Error('上传完成响应缺少资源 ID');
    const serverSize = Number(result.size);
    const sizeKb = Number.isFinite(serverSize) && serverSize > 0
      ? serverSize
      : Math.round((size / 1024) * 10) / 10;
    return {
      // 与 resolveResource 同款容错（上游81ae3c5）：去前导斜杠 + 空白/%20
      uuid: uuid.replace(/^\//, '').replace(/\s|%20/g, ''),
      kind: result.kind || item.kind,
      sizeKb,
      type: result.type || item.type,
      name: result.name || item.name,
    };
  } finally {
    stopCrawl();
  }
}
