/*
 * Nightcord Relay - 第三���客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ANON_MAX_UPLOAD_BYTES,
  DIRECT_UPLOAD_MAX_BYTES,
  setGatewaySender,
  uploadFile,
  type GatewaySender,
  type UploadItem,
} from '../src/net/upload.ts';
import { fileToken, imageToken, musicToken } from '../src/sekai/compose.ts';

// RN 全局；node 测试里没有
(globalThis as { __DEV__?: boolean }).__DEV__ = false;

function item(overrides: Partial<UploadItem> = {}): UploadItem {
  return {
    uri: 'file:///tmp/photo.png',
    name: 'photo.png',
    type: 'image/png',
    size: 2048,
    kind: 'image',
    w: 640,
    h: 480,
    ...overrides,
  };
}

/** 注入式假网关：记录调用；可配置前 N 次失败（模拟源站降级）。 */
function installFakeGateway(options: { failFirst?: number; failStatus?: number } = {}) {
  const calls: { url: string; method: string; fields: Record<string, string>; item: UploadItem }[] = [];
  let failuresLeft = options.failFirst ?? 0;
  const sender: GatewaySender = async (url, method, fields, uploadItem, onBytes) => {
    calls.push({ url, method, fields, item: uploadItem });
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      const status = options.failStatus ?? 522;
      const error = new Error(`传输失败 (${status})`) as Error & { status: number };
      error.status = status;
      throw error;
    }
    onBytes(1);
  };
  setGatewaySender(sender);
  return { calls, restore: () => setGatewaySender(null) };
}

/** init/complete 的假 fetch。 */
function installFakeFetch() {
  const fetchCalls: { url: string; body: Record<string, unknown> }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    if (url.endsWith('/v2/upload/init')) {
      return new Response(
        JSON.stringify({
          uuid: '11111111-1111-4111-8111-111111111111',
          upload: { url: 'https://upload.example.com/', method: 'POST', fields: { key: 'k', policy: 'P' } },
          complete_token: 'COMPLETE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/v2/upload/complete')) {
      return new Response(
        JSON.stringify({
          uuid: '11111111-1111-4111-8111-111111111111',
          type: 'image/png',
          size: 2.5,
          name: 'photo.png',
          kind: 'image',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { fetchCalls, restore: () => { globalThis.fetch = realFetch; } };
}

test('上传三步走：init → 网关 → complete，进度以 100 收尾', async () => {
  const fetch = installFakeFetch();
  const gateway = installFakeGateway();
  const progress: number[] = [];
  try {
    const result = await uploadFile(item(), (percent) => progress.push(percent));
    assert.equal(result.uuid, '11111111-1111-4111-8111-111111111111');
    assert.equal(result.sizeKb, 2.5);
    assert.equal(result.kind, 'image');

    assert.deepEqual(
      fetch.fetchCalls.map((call) => new URL(call.url).pathname),
      ['/v2/upload/init', '/v2/upload/complete'],
    );
    // init 请求体带上 kind 和图片尺寸
    assert.equal(fetch.fetchCalls[0].body.kind, 'image');
    assert.equal(fetch.fetchCalls[0].body.w, 640);
    assert.equal(fetch.fetchCalls[0].body.h, 480);

    assert.equal(gateway.calls.length, 1);
    assert.equal(gateway.calls[0].url, 'https://upload.example.com/');
    // init 返回的签名字段原样透传给网关
    assert.equal(gateway.calls[0].fields.key, 'k');

    assert.ok(progress.length > 0, '应该有进度回调');
    assert.equal(progress.at(-1), 100, '最终进度必须是 100');
    assert.ok(
      progress.every((value, index) => index === 0 || value >= progress[index - 1]),
      '进度不能回退',
    );
  } finally {
    fetch.restore();
    gateway.restore();
  }
});

test('大小上限：0 字节、超 800 MiB、超匿名 512 MiB 都在发请求前拒掉', async () => {
  const fetch = installFakeFetch();
  const gateway = installFakeGateway();
  try {
    await assert.rejects(() => uploadFile(item({ size: 0 })), /文件大小/);
    await assert.rejects(
      () => uploadFile(item({ size: DIRECT_UPLOAD_MAX_BYTES + 1 })),
      /800 MiB/,
    );
    await assert.rejects(
      () => uploadFile(item({ size: ANON_MAX_UPLOAD_BYTES + 1 })),
      /512 MiB/,
    );
    assert.equal(fetch.fetchCalls.length, 0, '不该发出任何网络请求');
  } finally {
    fetch.restore();
    gateway.restore();
  }
});

test('init 响应缺 upload.url 或 complete_token → 报响应不完整', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  const gateway = installFakeGateway();
  try {
    await assert.rejects(() => uploadFile(item()), /响应不完整/);
  } finally {
    globalThis.fetch = realFetch;
    gateway.restore();
  }
});

test('网关通道没接线 → 明确报错而不是静默', async () => {
  setGatewaySender(null);
  const fetch = installFakeFetch();
  try {
    await assert.rejects(() => uploadFile(item()), /未接线/);
  } finally {
    fetch.restore();
  }
});

// --- token 生成 ----------------------------------------------------------------

test('imageToken：w/h 数字字段在前，name 可编码', () => {
  assert.equal(
    imageToken('uuid-1', { w: 640, h: 480, name: 'photo.png' }),
    '<$SEKAI:Image:w=640;h=480;name=photo.png:uuid-1>',
  );
  // 没有尺寸就不带 w/h
  assert.equal(imageToken('uuid-1', { name: 'a.png' }), '<$SEKAI:Image:name=a.png:uuid-1>');
});

test('fileToken：type/name/size，size 是数字不编码', () => {
  assert.equal(
    fileToken('uuid-2', { type: 'application/pdf', name: 'report.pdf', sizeKb: 204.8 }),
    '<$SEKAI:Files:type=application/pdf;name=report.pdf;size=204.8:uuid-2>',
  );
  // size 缺省就不写这个字段
  assert.equal(
    fileToken('uuid-2', { type: 'text/plain', name: 'a.txt' }),
    '<$SEKAI:Files:type=text/plain;name=a.txt:uuid-2>',
  );
});

test('musicToken：type → duration → title，不带 name（预算约束）', () => {
  assert.equal(
    musicToken('uuid-3', { type: 'audio/mpeg', title: '夜に駆ける', durationSec: 253.4 }),
    '<$SEKAI:Files:type=audio/mpeg;duration=253;title=夜に駆ける:uuid-3>',
  );
  // 无效时长直接省略
  assert.equal(
    musicToken('uuid-3', { type: 'audio/mpeg', title: 't', durationSec: 0 }),
    '<$SEKAI:Files:type=audio/mpeg;title=t:uuid-3>',
  );
});

test('超长字段被裁后 token 仍在 256 字符内且结构完整', () => {
  const token = fileToken('u', { type: 'application/octet-stream', name: 'n'.repeat(300), sizeKb: 1 });
  assert.ok(token.length <= 256, `超了：${token.length}`);
  assert.ok(token.startsWith('<$SEKAI:Files:'));
  assert.ok(token.endsWith(':u>'));
});

// --- 网关重试 ------------------------------------------------------------------

test('网关 522 瞬态失败 → 退避重试后成功（2026-11-13 源站降级实锤）', async () => {
  const fetch = installFakeFetch();
  const gateway = installFakeGateway({ failFirst: 1, failStatus: 522 });
  try {
    const result = await uploadFile(item());
    assert.equal(result.uuid, '11111111-1111-4111-8111-111111111111');
    assert.equal(gateway.calls.length, 2, '第一次 522 后应自动重试一次');
  } finally {
    fetch.restore();
    gateway.restore();
  }
});

test('网关 403 策略拒绝 → 不重试，直接抛', async () => {
  const fetch = installFakeFetch();
  const gateway = installFakeGateway({ failFirst: 5, failStatus: 403 });
  try {
    await assert.rejects(() => uploadFile(item()), /403/);
    assert.equal(gateway.calls.length, 1, '4xx 不该重试');
  } finally {
    fetch.restore();
    gateway.restore();
  }
});
