/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as SQLite from 'expo-sqlite';

export type StoredMessage = {
  room: string;
  seq: number;
  ts: number;
  sender: string;
  body: string;
  self: boolean;
};

export type OutboxItem = {
  cmsgId: string;
  room: string;
  body: string;
  createdAt: number;
};

type MessageRow = {
  room: string;
  seq: number;
  ts: number;
  sender: string;
  body: string;
  self: number;
};

type OutboxRow = {
  cmsg_id: string;
  room: string;
  body: string;
  created_at: number;
};

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

/**
 * expo-sqlite 的 withTransactionAsync 不可重入：历史回填与实时消息并发写入
 * 会抛 "cannot start a transaction within a transaction"。所有写入排成一队。
 */
let writeChain: Promise<unknown> = Promise.resolve();

function serializedWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task);
  writeChain = run.catch(() => undefined);
  return run;
}

async function open(): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync('nightcord.db');
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS messages (
      room TEXT NOT NULL,
      seq INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      sender TEXT NOT NULL,
      body TEXT NOT NULL,
      self INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (room, seq)
    );
    CREATE TABLE IF NOT EXISTS outbox (
      cmsg_id TEXT PRIMARY KEY,
      room TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  return db;
}

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) dbPromise = open();
  return dbPromise;
}

export async function getKey(key: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
  return row ? row.value : null;
}

export async function setKey(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('INSERT OR REPLACE INTO kv(key, value) VALUES (?, ?)', key, value);
}

export async function insertMessages(room: string, messages: StoredMessage[]): Promise<void> {
  if (!messages.length) return;
  await serializedWrite(async () => {
    const db = await getDb();
    for (const message of messages) {
      await db.runAsync(
        'INSERT OR IGNORE INTO messages(room, seq, ts, sender, body, self) VALUES (?, ?, ?, ?, ?, ?)',
        room,
        message.seq,
        message.ts,
        message.sender,
        message.body,
        message.self ? 1 : 0,
      );
    }
  });
}

export async function listMessages(room: string, limit = 200): Promise<StoredMessage[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<MessageRow>(
    `SELECT room, seq, ts, sender, body, self FROM (
       SELECT room, seq, ts, sender, body, self FROM messages
        WHERE room = ? ORDER BY seq DESC LIMIT ?
     ) ORDER BY seq ASC`,
    room,
    limit,
  );
  return rows.map((row) => ({
    room: row.room,
    seq: row.seq,
    ts: row.ts,
    sender: row.sender,
    body: row.body,
    self: row.self === 1,
  }));
}

export async function getLastSeq(room: string): Promise<number> {
  const value = await getKey(`seq:${room}`);
  return value ? Number(value) : 0;
}

export async function setLastSeq(room: string, seq: number): Promise<void> {
  await setKey(`seq:${room}`, String(seq));
}

export async function getReadSeq(room: string): Promise<number> {
  const value = await getKey(`read:${room}`);
  return value ? Number(value) : 0;
}

export async function setReadSeq(room: string, seq: number): Promise<void> {
  await setKey(`read:${room}`, String(seq));
}

/** 未读 = seq 大于已读游标的条数。 */
export async function countUnread(room: string): Promise<number> {
  const readSeq = await getReadSeq(room);
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM messages WHERE room = ? AND seq > ?',
    room,
    readSeq,
  );
  return row ? row.n : 0;
}

/** 已读游标之后的消息（供未读/@ 统计）。 */
export async function messagesSince(room: string, seq: number, limit = 200): Promise<StoredMessage[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<MessageRow>(
    `SELECT room, seq, ts, sender, body, self FROM messages
      WHERE room = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
    room,
    seq,
    limit,
  );
  return rows.map((row) => ({
    room: row.room,
    seq: row.seq,
    ts: row.ts,
    sender: row.sender,
    body: row.body,
    self: row.self === 1,
  }));
}

export async function addOutbox(item: OutboxItem): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO outbox(cmsg_id, room, body, created_at) VALUES (?, ?, ?, ?)',
    item.cmsgId,
    item.room,
    item.body,
    item.createdAt,
  );
}

export async function removeOutbox(cmsgId: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM outbox WHERE cmsg_id = ?', cmsgId);
}

export async function listOutbox(room: string): Promise<OutboxItem[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<OutboxRow>(
    'SELECT cmsg_id, room, body, created_at FROM outbox WHERE room = ? ORDER BY created_at ASC',
    room,
  );
  return rows.map((row) => ({
    cmsgId: row.cmsg_id,
    room: row.room,
    body: row.body,
    createdAt: row.created_at,
  }));
}
