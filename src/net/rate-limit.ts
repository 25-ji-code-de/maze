/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * 服务端限流的冷却闸（对齐上游 caae885 的 deferReconnect 语义）。
 *
 * 上游新限流（backend/README）：访客消息/连接/会话都是滚动窗口，撞限时
 * 服务端在错误帧里带 `retryAfter`（秒），关帧场景再带 `reconnectAfter`；
 * HTTP 429 另有 Retry-After 头。客户端要把这段冷却并进重连调度——
 * 否则退避上限（30s）远小于服务端冷却（可达分钟级），重连风暴会再撞
 * 升级限流（WS 升级 20/min），被反复关 1013。
 *
 * 同一个闸也管发送：冷却期内 outbox 不许再 flush，"冷却中反复发帧"
 * 是服务端直接关连接的另一条红线。
 */

/** 冷却上限：与上游 deferReconnect 一致（3600 秒）。 */
const MAX_DEFER_SECONDS = 3600;

export class ReconnectGate {
  private notBeforeMs = 0;

  /** 按服务端给的秒数推迟；多次 defer 取最晚的时刻。 */
  defer(seconds: number): void {
    if (Number.isFinite(seconds) && seconds > 0) {
      this.notBeforeMs = Math.max(this.notBeforeMs, Date.now() + Math.min(seconds, MAX_DEFER_SECONDS) * 1000);
    }
  }

  /** 冷却剩余毫秒（0 = 放行）。 */
  remaining(): number {
    return Math.max(0, this.notBeforeMs - Date.now());
  }

  /** 冷却期内为 true：发送/flush 应该按兵不动。 */
  get blocked(): boolean {
    return this.remaining() > 0;
  }

  /** 测试与断线重置用。 */
  reset(): void {
    this.notBeforeMs = 0;
  }
}

/**
 * 从错误帧解析冷却秒数。
 * 关帧场景 reconnectAfter 优先（服务端明说"多久后才许重连"），
 * 普通限流帧只有 retryAfter。
 */
export function retryAfterFromFrame(frame: Record<string, unknown>): number | null {
  const value = frame.reconnectAfter ?? frame.retryAfter;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
