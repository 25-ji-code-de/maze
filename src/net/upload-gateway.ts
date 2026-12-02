/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * 网关上传的平台实现：expo-file-system 的原生 multipart。
 *
 * 为什么不用 RN 自带的 XMLHttpRequest + FormData（第一版就是这么写的，真机
 * 400 InvalidRequest 实锤）：RN Android 把文件 part 包成 contentLength() =
 * inputStream.available() 的 RequestBody——对 content:// 流这个值不可靠，
 * 报小了服务端按声明长度读到截断的 multipart，OSS 直接判 InvalidRequest
 * （对照实验：正确长度 204，报小长度 400，错误体一字不差）。
 *
 * expo-file-system 的实现用 ContentResolver 查 content:// 的真实长度、
 * 一次性缓存，multipart 由原生按 File 构造——长度和分段都是对的；
 * 进度也由原生计数（含分段开销，上层按 0–92% 折算）。
 */

import { File, UploadType } from 'expo-file-system';
import type { GatewaySender, UploadItem } from './upload';

/**
 * 文件的真实字节数。init 必须用它——picker 报的 `fileSize` 在触发重编码
 * （image-picker quality）时是**源文件**的大小，和落盘的缓存文件能差出几十
 * 字节；policy 的 content-length-range 是按 init 的 size 签的死范围，
 * 差 1 字节都是 400（2026-11-14 真机抓包实锤：签 358471、实际 358492）。
 * 读不到（极端 URI）返回0，调用方退回 picker 的值。
 */
export async function resolveUploadSize(uri: string): Promise<number> {
  try {
    return new File(uri).size;
  } catch {
    return 0;
  }
}

/** 给错误挂 status（网络层为 0），供 uploadFile 的重试判定。 */
function gatewayError(status: number, body: string): Error & { status: number } {
  const error = new Error(`传输失败 (${status})${body ? `：${body.slice(0, 400)}` : ''}`) as Error & {
    status: number;
  };
  error.status = status;
  return error;
}

export const expoGatewayUpload: GatewaySender = async (url, method, fields, item, onBytes) => {
  const file = new File(item.uri);
  try {
    const result = await file.upload(url, {
      httpMethod: method === 'PUT' || method === 'PATCH' ? method : 'POST',
      uploadType: UploadType.MULTIPART,
      parameters: fields,
      // 注意：expo 的默认 fieldName 是文件名而不是 'file'，必须显式指定
      fieldName: 'file',
      mimeType: item.type,
      onProgress: ({ bytesSent, totalBytes }) => {
        if (totalBytes > 0) onBytes(Math.min(1, bytesSent / totalBytes));
      },
    });
    if (result.status >= 200 && result.status < 300) return;
    if (__DEV__) console.log('[upload] 网关失败', result.status, result.body.slice(0, 200));
    throw gatewayError(result.status, result.body);
  } catch (error) {
    // expo 的网络层失败（DNS/超时）不带 status：按 0（瞬态）处理，交给重试
    if (error instanceof Error && 'status' in error) throw error;
    if (__DEV__) console.log('[upload] 网关网络错误', String(error));
    throw gatewayError(0, error instanceof Error ? error.message : String(error));
  }
};
