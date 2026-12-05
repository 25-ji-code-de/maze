/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as SQLite from 'expo-sqlite';

export type StoredMessage = {
  /** 上游（中继）地址：每台上游的 seq 各自从 1 编号，必须分开存 */
  source: string;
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
  source: string;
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

const SCHEMA_VERSION = 2;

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
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  if ((row?.user_version ?? 0) < SCHEMA_VERSION) await migrate(db);
  return db;
}

/**
 * v2：messages 从主键 (room, seq) 改成 (source, room, seq)。
 * 换上游后 seq 会从 1 重新编号，只按 (room, seq) 存会让新旧两台上游互相顶掉，
 * 于是旧记录被删、新记录被排到中间。这里保留旧记录，按上游分开编号。
 */
async function migrate(db: SQLite.SQLiteDatabase): Promise<void> {
  // 用表结构而不是版本号判断：版号读错也不会把旧数据贴到错的上游上
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(messages)');
  if (!columns.some((column) => column.name === 'source')) {
    const legacyRelay = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key = 'relayUrl'");
    const source = legacyRelay?.value ?? '';
    const existing = columns.length > 0;
    if (existing) {
      await db.execAsync('ALTER TABLE messages RENAME TO messages_v1;');
    }
    await db.execAsync(`
      CREATE TABLE messages (
        source TEXT NOT NULL,
        room TEXT NOT NULL,
        seq INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        sender TEXT NOT NULL,
        body TEXT NOT NULL,
        self INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (source, room, seq)
      );
      CREATE UNIQUE INDEX messages_dedupe ON messages(room, ts, sender, body);
    `);
    if (existing) {
      // 老库里没有上游信息，按上次连的那台上游归档。
      // GROUP BY 兜一层：v1 主键只有 (room, seq)，万一同一句被存过两次，
      // 建唯一索引会直接失败、库打不开。
      await db.runAsync(
        `INSERT OR IGNORE INTO messages(source, room, seq, ts, sender, body, self)
           SELECT ?, m.room, m.seq, m.ts, m.sender, m.body, m.self
             FROM messages_v1 AS m
            WHERE m.rowid IN (SELECT MIN(rowid) FROM messages_v1 GROUP BY room, ts, sender, body)`,
        source,
      );
      await db.execAsync('DROP TABLE messages_v1;');
      for (const prefix of ['seq', 'read']) {
        const rows = await db.getAllAsync<{ key: string; value: string }>('SELECT key, value FROM kv WHERE key LIKE ?', `${prefix}:%`);
        for (const old of rows) {
          const room = old.key.slice(prefix.length + 1);
          await db.runAsync('INSERT OR REPLACE INTO kv(key, value) VALUES (?, ?)', `${prefix}:${source}:${room}`, old.value);
          await db.runAsync('DELETE FROM kv WHERE key = ?', old.key);
        }
      }
    }
  }
  await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION};`);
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
        'INSERT OR IGNORE INTO messages(source, room, seq, ts, sender, body, self) VALUES (?, ?, ?, ?, ?, ?, ?)',
        message.source,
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

/**
 * 一个房间的消息，含所有上游。上游的 ts 是同一台上游给的，跨上游也是同一个时间轴，
 * 所以显示顺序按 ts 排——两台上游的 seq 不可比。
 */
export async function listMessages(room: string, limit = 200): Promise<StoredMessage[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<MessageRow>(
    `SELECT source, room, seq, ts, sender, body, self FROM (
       SELECT source, room, seq, ts, sender, body, self FROM messages
        WHERE room = ? ORDER BY ts DESC, seq DESC LIMIT ?
     ) ORDER BY ts ASC, seq ASC`,
    room,
    limit,
  );
  return rows.map(toStoredMessage);
}

/**
 * 以 seq 为上界往老方向取一窗（含 seq 本身），用于书签不在最近 N 条时本地补载。
 * seq 是 (source, room) 内唯一，按 source 过滤避免跨上游撞号。
 */
export async function listMessagesUptoSeq(
  source: string,
  room: string,
  seq: number,
  limit = 200,
): Promise<StoredMessage[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<MessageRow>(
    `SELECT source, room, seq, ts, sender, body, self FROM (
       SELECT source, room, seq, ts, sender, body, self FROM messages
        WHERE source = ? AND room = ? AND seq <= ?
        ORDER BY seq DESC LIMIT ?
     ) ORDER BY ts ASC, seq ASC`,
    source,
    room,
    seq,
    limit,
  );
  return rows.map(toStoredMessage);
}

/** seq ∈ [from, to) 按 seq 升序；补书签与最近窗口之间的断层，保证 offset 连续。 */
export async function listMessagesSeqRange(
  source: string,
  room: string,
  fromSeq: number,
  toSeq: number,
  limit = 400,
): Promise<StoredMessage[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<MessageRow>(
    `SELECT source, room, seq, ts, sender, body, self FROM messages
      WHERE source = ? AND room = ? AND seq >= ? AND seq < ?
      ORDER BY seq ASC LIMIT ?`,
    source,
    room,
    fromSeq,
    toSeq,
    limit,
  );
  return rows.map(toStoredMessage);
}

/**
 * 给「上游只给 timestamp、不给 seq」的协议分配本地序号。
 *
 * seq 在同一 (source, room) 内严格递增；服务端每次连上都会把历史整段重放，
 * 重放到的消息已经存在（唯一索引 room+ts+sender+body），于是 changes 为 0，
 * 这里返回 null —— 调用方据此跳过游标推进与未读统计，否则重放会把游标越推越高。
 */
export async function appendMessage(
  source: string,
  room: string,
  message: { ts: number; sender: string; body: string; self: boolean },
): Promise<number | null> {
  return serializedWrite(async () => {
    const db = await getDb();
    const result = await db.runAsync(
      `INSERT OR IGNORE INTO messages(source, room, seq, ts, sender, body, self)
       SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?
         FROM messages WHERE source = ? AND room = ?`,
      source,
      room,
      message.ts,
      message.sender,
      message.body,
      message.self ? 1 : 0,
      source,
      room,
    );
    if (!result.changes) return null;
    const row = await db.getFirstAsync<{ seq: number }>(
      'SELECT seq FROM messages WHERE room = ? AND ts = ? AND sender = ? AND body = ?',
      room,
      message.ts,
      message.sender,
      message.body,
    );
    return row ? row.seq : null;
  });
}

export async function getLastSeq(source: string, room: string): Promise<number> {  const value = await getKey(`seq:${source}:${room}`);
  return value ? Number(value) : 0;
}

export async function setLastSeq(source: string, room: string, seq: number): Promise<void> {
  await setKey(`seq:${source}:${room}`, String(seq));
}

export async function getReadSeq(source: string, room: string): Promise<number> {
  const value = await getKey(`read:${source}:${room}`);
  return value ? Number(value) : 0;
}

export async function setReadSeq(source: string, room: string, seq: number): Promise<void> {
  await setKey(`read:${source}:${room}`, String(seq));
}

/**
 * 阅读位置书签（对齐上游 nightcord-reading，2026-12-02 T16.2）：
 * 滚动离开底部时记下「最新可见消息的 seq + 滚动偏移」，进房时恢复到这。
 * 到达底部即清除（= 读到最新，下次进房直接落底）。
 */
export type ReadingPosition = {
  /** 最新一条可见消息的 seq（恢复用它 scrollToIndex，比 offset 抗内容增删） */
  seq: number;
  /** 该位置的滚动偏移（seq 找不到时的兜底） */
  offset: number;
  /** 该消息的 ts（快速比对 & 展示用） */
  ts: number;
};

export async function getReadPos(source: string, room: string): Promise<ReadingPosition | null> {
  const value = await getKey(`readpos:${source}:${room}`);
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as ReadingPosition;
    return Number.isFinite(parsed.seq) ? parsed : null;
  } catch {
    return null;
  }
}

export async function setReadPos(
  source: string,
  room: string,
  pos: ReadingPosition | null,
): Promise<void> {
  if (!pos) {
    await setKey(`readpos:${source}:${room}`, '');
    return;
  }
  await setKey(`readpos:${source}:${room}`, JSON.stringify(pos));
}

/** 未读 = 当前上游 seq 大于已读游标的条数（别的上游的记录早就算读过了）。 */
export async function countUnread(source: string, room: string): Promise<number> {
  const readSeq = await getReadSeq(source, room);
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM messages WHERE source = ? AND room = ? AND seq > ?',
    source,
    room,
    readSeq,
  );
  return row ? row.n : 0;
}

/** 已读游标之后的消息（供未读/@ 统计）。 */
export async function messagesSince(source: string, room: string, seq: number, limit = 200): Promise<StoredMessage[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<MessageRow>(
    `SELECT source, room, seq, ts, sender, body, self FROM messages
      WHERE source = ? AND room = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
    source,
    room,
    seq,
    limit,
  );
  return rows.map(toStoredMessage);
}

function toStoredMessage(row: MessageRow): StoredMessage {
  return {
    source: row.source,
    room: row.room,
    seq: row.seq,
    ts: row.ts,
    sender: row.sender,
    body: row.body,
    self: row.self === 1,
  };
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
