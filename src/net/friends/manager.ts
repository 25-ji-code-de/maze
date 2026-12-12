/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 好友管理器：移植上游 nightcord/js/services/friends.js（协议在 backend/src/social.ts）。
 *
 * 与私信的区别：好友没有 WS、没有推送，服务端也不会主动告诉你关系变了——
 * 只能「登录态变化 / 回到前台 / 用户下拉」时拉一次列表。
 */

import { WEB_ORIGIN, type Settings } from '../../config';
import * as sekaiPass from '../sekai-pass';
import { friendsStore, type FriendsViewState } from './store';
import {
  SocialError,
  applyRelation,
  type FriendAction,
  type FriendPerson,
  type FriendState,
} from './types';

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_LIMIT = 10;

type FriendsDeps = {
  fetcher?: typeof fetch;
  getAccessToken?: (force?: boolean) => Promise<string | null>;
  /** 当前账号（sekai:<sub>）；null = 未登录 */
  getUserId?: () => string | null;
};

function httpBase(upstreamOrigin: string): string {
  return upstreamOrigin.replace(/^ws/, 'http').replace(/\/$/, '');
}

export class FriendsManager {
  private base = '';
  private generation = 0;
  private stopped = true;
  private userId = '';
  /** 是否已把资料推给服务端（没推过就搜不到自己） */
  private registered = false;
  private people: FriendPerson[] = [];
  private results: FriendPerson[] = [];
  private pending = new Set<string>();
  private searching = false;
  private refreshing: Promise<void> | null = null;

  private deps: FriendsDeps;

  constructor(deps: FriendsDeps = {}) {
    this.deps = deps;
  }

  // --- 生命周期 -----------------------------------------------------------

  start(settings: Settings): void {
    this.base = httpBase(settings.upstreamOrigin) + '/api/social';
    this.stopped = false;
    void this.syncAuth();
  }

  stop(): void {
    this.stopped = true;
    this.reset();
  }

  /** 回到前台 / 用户下拉：拉一次列表（好友没有推送通道）。 */
  resume(): void {
    if (this.stopped || !this.userId) return;
    void this.refresh().catch(() => undefined);
  }

  /** 登录态变化（App 用 sekaiPass.subscribe 转发）。 */
  async syncAuth(): Promise<void> {
    if (this.stopped) return;
    const next = this.currentUserId();
    if (!next) {
      this.reset();
      return;
    }
    if (next !== this.userId) {
      this.userId = next;
      this.registered = false;
      this.people = [];
      this.results = [];
      this.push({ ready: false, status: '' });
    }
    try {
      await this.ensureRegistered();
      await this.refresh();
    } catch (failure) {
      this.push({ error: messageOf(failure), status: '' });
    }
  }

  // --- 数据加载 -----------------------------------------------------------

  /** POST /me：把最新资料（昵称/头像）推给服务端，之后才能被搜到。 */
  async ensureRegistered(): Promise<void> {
    if (this.registered || !this.userId) return;
    const gen = this.generation;
    await this.call('/me', {}, gen);
    if (gen !== this.generation) return;
    this.registered = true;
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const gen = this.generation;
    if (!this.userId) {
      this.push({ ready: true, people: [] });
      return;
    }
    this.refreshing = (async () => {
      const people: FriendPerson[] = [];
      let cursor = '';
      try {
        for (let page = 0; page < PAGE_LIMIT; page += 1) {
          const value = await this.call<{ people?: FriendPerson[]; next?: string | null }>(
            `/friends${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
            undefined,
            gen,
          );
          if (gen !== this.generation) return;
          for (const person of value.people ?? []) {
            if (person?.profile?.id) people.push(person);
          }
          cursor = value.next || '';
          if (!cursor) break;
        }
        this.people = people;
        this.push({ ready: true, status: '', error: '' });
      } catch (failure) {
        if (gen !== this.generation) return;
        this.push({ status: messageOf(failure) });
      } finally {
        if (this.generation === gen) this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  async search(query: string): Promise<void> {
    const q = query.trim();
    if (!q) {
      this.results = [];
      this.push({ results: [], searchNote: '' });
      return;
    }
    const gen = this.generation;
    this.searching = true;
    this.push({ searching: true, searchNote: '', error: '' });
    try {
      const value = await this.call<{ people?: FriendPerson[] }>(
        `/search?q=${encodeURIComponent(q)}`,
        undefined,
        gen,
      );
      if (gen !== this.generation) return;
      this.results = (value.people ?? []).filter((person) => person?.profile?.id);
      this.push({
        results: this.results,
        searching: false,
        searchNote: this.results.length ? '' : '没有找到这个账号。',
      });
    } catch (failure) {
      if (gen !== this.generation) return;
      this.results = [];
      this.push({ results: [], searching: false, searchNote: messageOf(failure) });
    }
  }

  /** 关系操作；requestId 是 accept/decline/cancel/remove 的并发校验凭据。 */
  async act(peerId: string, action: FriendAction, requestId?: string | null): Promise<void> {
    const gen = this.generation;
    this.pending.add(peerId);
    this.push({ error: '' });
    try {
      const value = await this.call<{ state: FriendState; requestId: string | null }>(
        '/friends',
        {
          peerId,
          action,
          ...(requestId ? { requestId } : {}),
        },
        gen,
      );
      if (gen !== this.generation) return;
      const state = value.state ?? (action === 'accept' ? 'friends' : 'none');
      const nextId = value.requestId ?? null;
      this.people = applyRelation(this.people, peerId, state, nextId);
      this.results = applyRelation(this.results, peerId, state, nextId);
      // request 的响应也可能只是「维持原状」，accept 后要把对方并入好友列表
      if (action === 'request' || action === 'accept') await this.refresh();
    } catch (failure) {
      if (gen !== this.generation) return;
      this.push({ error: messageOf(failure) });
    } finally {
      this.pending.delete(peerId);
      this.push({});
    }
  }

  // --- HTTP ---------------------------------------------------------------

  private currentUserId(): string | null {
    if (this.deps.getUserId) return this.deps.getUserId();
    const auth = sekaiPass.current();
    return auth.authenticated && auth.sub ? `sekai:${auth.sub}` : null;
  }

  private async token(gen: number): Promise<string> {
    const get = this.deps.getAccessToken ?? sekaiPass.accessToken;
    const token = await get();
    if (gen !== this.generation) throw new SocialError('stale_session');
    if (!token) throw new SocialError('login_required');
    return token;
  }

  private async call<T>(
    path: string,
    data?: Record<string, unknown>,
    gen = this.generation,
  ): Promise<T> {
    const token = await this.token(gen);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const fetcher = this.deps.fetcher ?? fetch;
      const response = await fetcher(this.base + path, {
        method: data === undefined ? 'GET' : 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: WEB_ORIGIN,
          ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      const value = (await response.json()) as T & { code?: string };
      if (gen !== this.generation) throw new SocialError('stale_session');
      if (!response.ok) throw new SocialError(value.code || 'service_unavailable', response.status);
      return value;
    } finally {
      clearTimeout(timer);
    }
  }

  // --- 状态推送 -----------------------------------------------------------

  private reset(): void {
    this.generation += 1;
    this.userId = '';
    this.registered = false;
    this.people = [];
    this.results = [];
    this.pending.clear();
    this.searching = false;
    this.refreshing = null;
    friendsStore.reset();
  }

  private push(patch: Partial<FriendsViewState> = {}): void {
    friendsStore.set({
      people: this.people,
      results: this.results,
      searching: this.searching,
      pending: [...this.pending],
      ...patch,
    });
  }
}

function messageOf(failure: unknown): string {
  if (failure instanceof SocialError) return failure.message;
  if (failure instanceof Error && failure.name === 'AbortError') return '请求超时，请检查网络。';
  return '操作未完成，请检查网络后重试。';
}

export const friendsManager = new FriendsManager();
