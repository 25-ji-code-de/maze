/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 一条消息落库之后的公共副作用：推进游标、算未读、算 @我、必要时发通知。
 * 中继和直连两条协议只在「怎么拿到 seq / 怎么算 self」上不同，其余完全一样。
 */

import type { Settings } from '../config';
import { countUnread, setLastSeq, setReadSeq, type StoredMessage } from '../db';
import { getViewingRoom, isViewingAtBottom, notifyMessage } from '../notify';
import { isMentioned } from '../sekai/mention.ts';
import { chatStore } from '../store';

/**
 * @param identity 自己的昵称，用来判 @我（两条协议都从连接帧里拿）
 * @param identityId 自己的 user.id（直连 session 帧才有；中继传空串），判 v2 Mention 用
 * @param options.notify 是否允许发通知。上游连上就重放历史，那批不能弹通知，
 *        否则第一次进房间会一次弹一百条。
 */
export async function deliver(
  settings: Settings,
  message: StoredMessage,
  identity: string,
  options: { notify?: boolean } = {},
  identityId = '',
): Promise<void> {
  await setLastSeq(message.source, message.room, message.seq);

  const isOpenRoom = message.room === settings.room;
  // 新语义（T16.2 对齐上游336554a）：看房但滚在上面读历史时不算「正在读」——
  // 计入未读、顶栏走字；只有停在底部才推进游标
  const isBeingRead = getViewingRoom() === message.room && isViewingAtBottom();
  const mentioned = !message.self && isMentioned(message.body, identity, identityId);

  if (isOpenRoom) chatStore.mergeMessages([message]);

  if (isBeingRead && isOpenRoom) {
    await setReadSeq(message.source, message.room, message.seq);
    chatStore.setUnread(message.room, 0);
    chatStore.setMentions(message.room, 0);
  } else {
    chatStore.setUnread(message.room, await countUnread(message.source, message.room));
    if (mentioned) {
      chatStore.setMentions(message.room, (chatStore.getState().mentions[message.room] ?? 0) + 1);
    }
  }

  const wanted = settings.notifyMode === 'mention' ? mentioned : true;
  if (options.notify !== false && !message.self && settings.notifications && wanted) {
    await notifyMessage({
      room: message.room,
      seq: message.seq,
      sender: message.sender,
      body: message.body,
    });
  }
}
