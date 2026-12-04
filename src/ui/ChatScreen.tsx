/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { MESSAGE_MAX_LENGTH, type Settings } from '../config';
import { listMessages, type StoredMessage } from '../db';
import { chatClient } from '../net/client';
import { ANON_MAX_UPLOAD_BYTES, uploadFile, type UploadItem } from '../net/upload';
import { resolveUploadSize } from '../net/upload-gateway';
import { isMentioned } from '../sekai/mention.ts';
import {
  colorHexChoices,
  fileToken,
  formatToken,
  imageToken,
  mentionToken,
  musicToken,
  replyToken,
} from '../sekai/compose';
import { StickerKeyboard } from '../sekai/components/StickerKeyboard';
import { MembersSheet } from './MembersSheet';
import { MentionSuggestions, type MentionCandidate } from '../sekai/components/MentionSuggestions';
import { StickerSuggestions } from '../sekai/components/StickerSuggestions';
import { SekaiBody } from '../sekai/render';
import { forwardBadge, parsePersonaMessage } from '../sekai/personas';
import { replyPreview } from '../sekai/reply';
import { formatMessageTime } from './timestamp';
import { applySugar } from '../sekai/sugar';
import { AI_PERSONAS } from '../sekai/personas';
import { type StickerIndex, isLoaded, loadStickerIndex, peekIndex } from '../sekai/stickers';
import { setViewingRoom } from '../notify';
import { chatStore, type Status } from '../store';
import { VoiceBar, VoiceProvider, VoiceToggle } from './VoicePanel';
import { color, radius, rgb, space, text, weight } from './theme';

const STATUS_TEXT: Record<Status, string> = {
  idle: '未连接',
  connecting: '连接中…',
  online: '在线',
  offline: '离线',
  auth_failed: '设备凭据无效',
};

export function ChatScreen({
  settings,
  onBack,
}: {
  settings: Settings;
  onBack: () => void;
}) {
  const state = useSyncExternalStore(chatStore.subscribe, chatStore.getState);
  const [draft, setDraft] = useState('');
  /** 输入框选区：插入面板要按选区包裹，不能总往末尾塞 */
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  /** 插入后要落到的光标位置；用完立刻放开控制权，别跟输入法抢 */
  const [forcedCaret, setForcedCaret] = useState<{ start: number; end: number } | null>(null);
  const [panel, setPanel] = useState<'none' | 'menu' | 'color' | 'stickers'>('none');
  const [replyTo, setReplyTo] = useState<{ ts: number; sender: string; body: string } | null>(null);
  const [error, setError] = useState('');
  const [membersOpen, setMembersOpen] = useState(false);
  /** 上传中：显示进度条用；null = 没有在传 */
  const [uploading, setUploading] = useState<{ name: string; percent: number } | null>(null);
  /** 贴纸索引：渲染与补全都用它，启动时拉一次 */
  const [stickers, setStickers] = useState<StickerIndex>(() => peekIndex());
  const listRef = useRef<FlatList<StoredMessage> | null>(null);
  const room = state.activeRoom || settings.room;

  /**
   * 列表是 inverted 的：数组倒序喂给 FlatList，index 0 画在最下面。
   * 这样「最新消息」永远在 offset 0，不用 scrollToEnd 去估内容高度
   * （估出来的位置一轮滚不到位，补滚一轮就是用户看到的「闪两下」）。
   */
  const reversed = useMemo(() => [...state.messages].reverse(), [state.messages]);

  /** 回复卡反查被回复的消息：按上游 ts 找，时间戳在一条房间里唯一。 */
  const byTs = useMemo(() => {
    const map = new Map<number, StoredMessage>();
    for (const message of state.messages) map.set(message.ts, message);
    return map;
  }, [state.messages]);

  /** 点回复卡：滚到那条消息，并闪一下高亮（上游 is-highlighted 的脉冲）。 */
  const [flashTs, setFlashTs] = useState<number | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpTo = useCallback(
    (ts: number) => {
      const index = reversed.findIndex((message) => message.ts === ts);
      if (index < 0) return;
      listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
      setFlashTs(ts);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlashTs(null), 2000);
    },
    [reversed],
  );

  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    },
    [],
  );

  useEffect(() => {
    setViewingRoom(room);
    return () => setViewingRoom(null);
  }, [room]);

  // 草稿属于具体房间：切房间不能把 A 房打到一半的话带到 B 房
  useEffect(() => {
    setDraft('');
  }, [room]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cached = await listMessages(room, 200);
      if (!cancelled && cached.length) chatStore.mergeMessages(cached);
      if (!cancelled) await chatClient.markRoomRead(room);
    })();
    return () => {
      cancelled = true;
    };
  }, [room]);

  /** 在光标/选区处插入文字，并把光标放到指定位置。 */
  const insert = (text: string, caretBack = 0) => {
    const start = Math.min(selection.start, selection.end);
    const end = Math.max(selection.start, selection.end);
    const next = draft.slice(0, start) + text + draft.slice(end);
    // 值会被截到上限，光标也得跟着截——否则光标会落在正文之外
    const value = next.slice(0, MESSAGE_MAX_LENGTH);
    const caret = Math.max(0, Math.min(start + text.length - caretBack, value.length));
    setDraft(value);
    setForcedCaret({ start: caret, end: caret });
    setPanel('none');
    setError('');
  };

  /** 用前后缀把选区包起来；没有选区就把光标夹在中间。 */
  const wrap = (prefix: string, suffix: string) => {
    const start = Math.min(selection.start, selection.end);
    const end = Math.max(selection.start, selection.end);
    const inner = draft.slice(start, end);
    if (!inner) {
      insert(prefix + suffix, suffix.length);
      return;
    }
    insert(prefix + inner + suffix);
  };

  /** 光标前正在写的 `[…`（没有闭合括号）→ 补全候选。其它情况不打断输入。 */
  const suggestQuery = useMemo(() => {
    const caret = Math.min(selection.start, selection.end);
    const head = draft.slice(0, caret);
    const open = head.lastIndexOf('[');
    if (open < 0) return null;
    // 已经闭合或换行就不算在写贴纸
    const tail = head.slice(open + 1);
    if (tail.includes(']') || tail.includes('\n')) return null;
    if (tail.length > 24) return null;
    return tail;
  }, [draft, selection]);

  /**
   * 光标前正在写的 `@…` → @ 补全候选。触发规则照上游 ui-autocomplete.js：
   * 查询里不能有空白和 <>:，@ 前面必须是行首或空白/标点（邮箱形态不算）。
   */
  const mentionQuery = useMemo(() => {
    const caret = Math.min(selection.start, selection.end);
    const head = draft.slice(0, caret);
    const at = head.lastIndexOf('@');
    if (at < 0) return null;
    const query = head.slice(at + 1);
    if (/[\s<>:]/.test(query)) return null;
    if (query.length > 24) return null;
    if (at > 0 && !/[\s([{，。！？、]/.test(head[at - 1])) return null;
    return { query, from: at };
  }, [draft, selection]);

  /** @ 补全候选：所有人 → AI 人设 → 在线名单（名单来自 presence 帧，天然已去重）。 */
  const mentionCandidates = useMemo<MentionCandidate[]>(
    () => [
      { type: 'all', id: '', name: 'everyone', detail: '所有人' },
      ...AI_PERSONAS.map((persona) => ({ type: 'ai' as const, id: persona, name: persona, detail: 'AI' })),
      ...state.members.map((member) => ({
        type: 'user' as const,
        id: member.id,
        name: member.name,
        detail: member.authenticated ? '在线 · 账号' : '在线 · 访客',
      })),
    ],
    [state.members],
  );

  /** 选中补全项：把 `@…` 整段换成 SEKAI v2 Mention token（其他端只认 token 形态的 at）。 */
  const insertMention = (candidate: MentionCandidate) => {
    if (!mentionQuery) return;
    const caret = Math.min(selection.start, selection.end);
    const token =
      candidate.type === 'all'
        ? mentionToken('all', '', undefined)
        : mentionToken(candidate.type, candidate.id, candidate.name);
    const next = draft.slice(0, mentionQuery.from) + token + ' ' + draft.slice(caret);
    if (next.length > MESSAGE_MAX_LENGTH) {
      setError(`插入后 ${next.length} 字符，超过上限 ${MESSAGE_MAX_LENGTH}`);
      return;
    }
    setError('');
    setDraft(next);
    const caretPos = mentionQuery.from + token.length + 1;
    setForcedCaret({ start: caretPos, end: caretPos });
  };

  useEffect(() => {
    if (isLoaded()) return;
    let cancelled = false;
    void loadStickerIndex().then((loaded) => {
      if (!cancelled) setStickers(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const send = () => {
    const body = draft.trim();
    if (!body) return;

    // ① 语法糖：||剧透|| → Format、[stamp0042] → Stamp（预算内才转）
    // ② 回复引用：引用 token 放最前面（规范 §4.5 的单行形态）
    const sugared = applySugar(body);
    const payload = replyTo ? `${replyToken(replyTo.ts)} ${sugared}` : sugared;

    if (payload.length > MESSAGE_MAX_LENGTH) {
      setError(`转换后 ${payload.length} 字符，超过上限 ${MESSAGE_MAX_LENGTH}；可以先少用几个格式`);
      return;
    }

    setError('');
    setReplyTo(null);
    setDraft('');
    setForcedCaret(null);
    void chatClient.send(payload);
    // 自己发完要能立刻看到：offset 0 就是最新，是精确位置，不存在估错的问题
    requestAnimationFrame(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }));
  };

  /**
   * 选文件 → 传到 SEKAI 存储 → 把 token 追加进草稿（上游语义：先占位后发送，
   * 用户发出去之前还能看到/删掉 token）。音乐靠 MIME 自动识别：audio/* 走
   * music token（title 取文件名），duration 等元数据留给播放器任务补。
   */
  const startUpload = async (kind: 'image' | 'file') => {
    setPanel('none');
    setError('');
    try {
      let item: UploadItem | null = null;
      if (kind === 'image') {
        const picked = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 0.9,
        });
        const asset = picked.assets?.[0];
        if (asset && !picked.canceled) {
          item = {
            uri: asset.uri,
            name: asset.fileName || 'image.jpg',
            type: asset.mimeType || 'image/jpeg',
            size: asset.fileSize ?? 0,
            kind: 'image',
            w: asset.width,
            h: asset.height,
          };
        }
      } else {
        const picked = await DocumentPicker.getDocumentAsync({
          type: '*/*',
          copyToCacheDirectory: true,
          multiple: false,
        });
        const asset = picked.canceled ? null : picked.assets[0];
        if (asset) {
          const mime = asset.mimeType || 'application/octet-stream';
          item = {
            uri: asset.uri,
            name: asset.name || 'file',
            type: mime,
            size: asset.size ?? 0,
            kind: mime.startsWith('audio/') ? 'music' : 'file',
          };
        }
      }
      if (!item) return;
      // init 的 size 必须是落盘文件的真实字节数：picker 的 fileSize 在重编码
      // 后对不上（policy 按 size 签死范围，差 1 字节都 400）
      const realSize = await resolveUploadSize(item.uri);
      if (realSize > 0) item = { ...item, size: realSize };
      if (!(item.size > 0)) {
        setError('无法读取文件大小，取消上传');
        return;
      }
      if (item.size > ANON_MAX_UPLOAD_BYTES) {
        setError('文件超过 512 MiB，移动端暂不支持上传');
        return;
      }

      const uploadingItem = item;
      setUploading({ name: uploadingItem.name, percent: 0 });
      const result = await uploadFile(uploadingItem, (percent) =>
        setUploading({ name: uploadingItem.name, percent }),
      );
      const token =
        result.kind === 'image'
          ? imageToken(result.uuid, { w: uploadingItem.w, h: uploadingItem.h, name: uploadingItem.name })
          : result.kind === 'music'
            ? musicToken(result.uuid, {
                type: result.type,
                title: uploadingItem.name.replace(/\.[^/.]+$/, ''),
              })
            : fileToken(result.uuid, { type: result.type, name: result.name, sizeKb: result.sizeKb });
      setDraft((previous) => `${previous ? `${previous} ` : ''}${token}`.slice(0, MESSAGE_MAX_LENGTH));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(null);
    }
  };

  const statusLine = [
    STATUS_TEXT[state.status],
    state.upstream === 'down' ? '上游断开' : null,
    state.detail || null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <VoiceProvider room={room} enabled={settings.mode === 'direct'}>
      <KeyboardAvoidingView
        style={styles.root}
        // 项目开了 edgeToEdge，adjustResize 不再改变窗口高度，键盘会直接盖住输入栏。
        // KeyboardAvoidingView 按键盘与自身底边算重叠高度，所以两个平台都交给它。
        behavior="padding"
      >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Pressable onPress={onBack} hitSlop={12}>
              <Text style={styles.back}>‹ 房间</Text>
            </Pressable>
            <Text style={styles.room}># {room}</Text>
            {/* 一行只放一件事：连上了就显示有几个人（可点开名单），没连上就说明为什么没连上。
                两行并排会挤在一起，也没必要——「在线」和「3 人在线」本来就是同一件事的两种说法。 */}
            {state.status === 'online' ? (
              <Pressable
                onPress={() => {
                  // 先向原生层要一次：后台漏掉的 presence 帧只能在这里补齐
                  chatClient.refreshMembers(room);
                  setMembersOpen(true);
                }}
                hitSlop={8}
              >
                <Text style={styles.memberCount}>{state.members.length} 人在线</Text>
              </Pressable>
            ) : (
              <Text style={styles.status}>{statusLine}</Text>
            )}
          </View>
          {/* 语音入口：Discord 式紧凑 pill，房间不支持语音时不渲染（VoiceToggle 自己判断） */}
          <VoiceToggle />
        </View>

        {/* 语音面板挂在顶栏下方：有人在语音时自己展开，已加入时变通话控制条 */}
        <VoiceBar />

      <FlatList
        ref={listRef}
        inverted
        data={reversed}
        keyExtractor={(item) => `${item.source}|${item.room}|${item.seq}`}
        contentContainerStyle={styles.list}
        renderItem={({ item, index }) => {
          // 自己发的（包括自己 @everyone）不标 @你——那是叫别人的
          const mine = !item.self && isMentioned(item.body, state.identity, state.identityId);
          // AI 代发：正文带 `[人设名]` 时，作者显示人设、后面挂「由 X 转发」，
          // 与上游 nightcord-mgr.js 的归一方式一致（见 docs/QUIRKS.md Q1）
          const persona = parsePersonaMessage(item.body);
          const author = persona ? persona.persona : item.sender || '未知';
          const body = persona ? persona.text : item.body;
          // 相邻同作者的消息折叠：名字只出现在组头，时戳挂在每条正文的行尾
          // （Discord cozy 的布局变体；比对的 author 要带人设，否则同一人发的
          // 人设消息和本人消息会被错误地折进一组）
          const prev = reversed[index + 1];
          const prevAuthor = prev
            ? (parsePersonaMessage(prev.body)?.persona ?? (prev.sender || '未知'))
            : null;
          const showHeader = prevAuthor === null || prev.sender !== item.sender || prevAuthor !== author;
          return (
            <Pressable
              // 长按一条消息就当作「回复这条」：比在每行塞一个按钮干净
              onLongPress={() =>
                setReplyTo({ ts: item.ts, sender: item.sender || '未知', body: item.body })
              }
              delayLongPress={400}
              style={[
                styles.row,
                mine && styles.rowMentioned,
                flashTs === item.ts && styles.rowFlash,
              ]}
            >
              {showHeader ? (
                <View style={styles.senderRow}>
                  <Text style={[styles.sender, item.self && styles.self]}>{author}</Text>
                  {persona ? (
                    <Text style={styles.forwardTag}>{forwardBadge(item.sender || '未知')}</Text>
                  ) : null}
                  {mine ? <Text style={styles.mentionTag}>@你</Text> : null}
                </View>
              ) : null}
              <View style={styles.bodyRow}>
                {/* SekaiBody 的根 View 不吃 style（只传给内部 Text），
                    要占满行宽把时戳顶到右缘得自己包一层 */}
                <View style={styles.bodyFill}>
                  <SekaiBody
                    body={body}
                    style={styles.body}
                    onJumpTo={jumpTo}
                    lookup={(ts) => byTs.get(ts)}
                  />
                </View>
                <Text style={styles.time}>{formatMessageTime(item.ts)}</Text>
              </View>
            </Pressable>
          );
        }}
        // 行高不固定，scrollToIndex 可能先失败：按平均高度估一个位置再重试一次
        onScrollToIndexFailed={(info) => {
          listRef.current?.scrollToOffset({
            offset: info.averageItemLength * info.index,
            animated: true,
          });
          setTimeout(() => {
            listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5 });
          }, 120);
        }}
      />

      {state.pending.length > 0 ? (
        <Text style={styles.pending}>
          {state.status === 'online'
            ? state.cooldownUntil > Date.now()
              ? `${state.pending.length} 条待发送，限流冷却 ${Math.max(1, Math.ceil((state.cooldownUntil - Date.now()) / 1000))}s，到点自动重发…`
              : `${state.pending.length} 条待发送，等待中继确认…`
            : `离线中：${state.pending.length} 条已暂存，恢复后自动发送`}
        </Text>
      ) : null}

      {replyTo ? (
        <View style={styles.replyBar}>
          <Text style={styles.replyBarText} numberOfLines={1}>
            ↩ {replyPreview(replyTo)}
          </Text>
          <Pressable onPress={() => setReplyTo(null)} hitSlop={10}>
            <Text style={styles.replyBarClose}>取消</Text>
          </Pressable>
        </View>
      ) : null}

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {draft.length > MESSAGE_MAX_LENGTH - 56 ? (
        <Text style={styles.counter}>
          {draft.length} / {MESSAGE_MAX_LENGTH}
        </Text>
      ) : null}

      {panel !== 'none' ? (
        <View style={styles.panel}>
          {panel === 'menu' ? (
            <>
              <Pressable style={styles.panelItem} onPress={() => wrap('||', '||')}>
                <Text style={styles.panelItemText}>剧透</Text>
              </Pressable>
              <Pressable style={styles.panelItem} onPress={() => setPanel('color')}>
                <Text style={styles.panelItemText}>颜色</Text>
              </Pressable>
              <Pressable
                style={styles.panelItem}
                onPress={() => {
                  // 贴纸键盘要占原来键盘的位置，先把系统键盘收起来
                  Keyboard.dismiss();
                  setPanel('stickers');
                }}
              >
                <Text style={styles.panelItemText}>贴纸</Text>
              </Pressable>
              <Pressable style={styles.panelItem} onPress={() => void startUpload('image')}>
                <Text style={styles.panelItemText}>图片</Text>
              </Pressable>
              <Pressable style={styles.panelItem} onPress={() => void startUpload('file')}>
                <Text style={styles.panelItemText}>文件</Text>
              </Pressable>
              <Pressable style={styles.panelBack} onPress={() => setPanel('none')}>
                <Text style={styles.panelItemText}>关闭</Text>
              </Pressable>
            </>
          ) : null}

          {panel === 'color' ? (
            <>
              {colorHexChoices.map((hex) => (
                <Pressable
                  key={hex}
                  style={[styles.swatch, { backgroundColor: `#${hex}` }]}
                  onPress={() => {
                    // 有选区就用 formatToken 生成完整 token（会自动处理 base64 与预算），
                    // 没选区就插一个空壳，光标停在正文位
                    const start = Math.min(selection.start, selection.end);
                    const end = Math.max(selection.start, selection.end);
                    const inner = draft.slice(start, end);
                    if (inner) insert(formatToken(inner, { color: hex }));
                    else insert(formatToken('', { color: hex }), 1);
                  }}
                />
              ))}
              <Pressable style={styles.panelBack} onPress={() => setPanel('menu')}>
                <Text style={styles.panelItemText}>返回</Text>
              </Pressable>
            </>
          ) : null}


        </View>
      ) : null}

      {/* 上传进度：对齐上游 fileUploadProgress——文件名 + 百分比 + 进度条 */}
      {uploading ? (
        <View style={styles.uploadRow}>
          <Text style={styles.uploadName} numberOfLines={1}>
            {uploading.name}
          </Text>
          <View style={styles.uploadTrack}>
            <View style={[styles.uploadFill, { width: `${uploading.percent}%` }]} />
          </View>
          <Text style={styles.uploadPercent}>{uploading.percent}%</Text>
        </View>
      ) : null}

      <View style={styles.composer}>
        <Pressable
          style={styles.toolButton}
          onPress={() => setPanel((previous) => (previous === 'none' ? 'menu' : 'none'))}
          hitSlop={6}
        >
          <Text style={styles.toolButtonText}>{panel === 'none' ? '+' : '×'}</Text>
        </Pressable>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="说点什么…"
          placeholderTextColor={rgb(color.fgSubtle)}
          // 上游硬限 256 字符：这里直接拦住，别等发出去被服务端拒收
          maxLength={MESSAGE_MAX_LENGTH}
          multiline
          // 插入后只控制一次光标位置，随后立刻放开，否则会和输入法抢
          selection={forcedCaret ?? undefined}
          onSelectionChange={(event) => {
            setSelection(event.nativeEvent.selection);
            if (forcedCaret) setForcedCaret(null);
          }}
          onSubmitEditing={send}
        />
        <Pressable style={styles.sendButton} onPress={send}>
          <Text style={styles.sendText}>发送</Text>
        </Pressable>
      </View>

      {/* 输入 `@关键字` 时的 @ 补全条：选中后插入 SEKAI v2 Mention token */}
      {mentionQuery !== null ? (
        <MentionSuggestions
          candidates={mentionCandidates}
          query={mentionQuery.query}
          onPick={insertMention}
        />
      ) : null}

      {/* 输入 `[分类_关键字` 时的补全条：规则与网页端一致 */}
      {suggestQuery !== null ? (
        <StickerSuggestions
          index={stickers}
          query={suggestQuery}
          onPick={(sticker) => {
            const start = Math.min(selection.start, selection.end);
            const head = draft.slice(0, start);
            const from = head.lastIndexOf('[');
            if (from < 0) return;
            const next = draft.slice(0, from) + `[${sticker.code}]` + draft.slice(start);
            setDraft(next.slice(0, MESSAGE_MAX_LENGTH));
            const caret = Math.min(from + sticker.code.length + 2, next.length);
            setForcedCaret({ start: caret, end: caret });
          }}
        />
      ) : null}

      <MembersSheet
        visible={membersOpen}
        members={state.members}
        onClose={() => setMembersOpen(false)}
      />

      {panel === 'stickers' ? (
        <StickerKeyboard
          onPick={(code) => {
            insert(`[${code}]`);
            setPanel('none');
          }}
        />
      ) : null}
      </KeyboardAvoidingView>
    </VoiceProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: rgb(color.canvas) },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: rgb(color.divider),
  },
  headerLeft: { flex: 1 },
  back: { color: rgb(color.accent), fontSize: 13, marginBottom: 4 },
  room: { color: rgb(color.fg), fontSize: text.lg, fontWeight: weight.semibold },
  status: { color: rgb(color.fgMuted), fontSize: 12, marginTop: 2 },
  list: { paddingHorizontal: 16, paddingVertical: 12, gap: 10 },
  row: { gap: 2, paddingVertical: 2, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: radius.sm },
  rowFlash: { backgroundColor: rgb(color.accentDeep, 0.32) },
  rowMentioned: {
    backgroundColor: rgb(color.warning, 0.1),
    borderLeftWidth: 2,
    borderLeftColor: rgb(color.warning),
    paddingLeft: 4,
  },
  senderRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bodyRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  bodyFill: { flex: 1 },
  memberCount: { color: rgb(color.accent), fontSize: text.meta, marginTop: 2 },
  forwardTag: { flexShrink: 1, color: rgb(color.fgSubtle), fontSize: 11 },
  // 时戳挂在正文行尾（折叠布局里不再跟名字挤一行）；顶对齐让多行正文也贴着首行
  time: {
    paddingTop: 3,
    color: rgb(color.fgSubtle),
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  mentionTag: { color: rgb(color.warning), fontSize: 11, fontWeight: '700' },
  sender: { color: rgb(color.fgMuted), fontSize: 12 },
  self: { color: rgb(color.accent) },
  body: { flex: 1, color: rgb(color.fg), fontSize: 15, lineHeight: 21 },
  pending: { color: rgb(color.fgMuted), fontSize: 12, paddingHorizontal: 16, paddingBottom: 4 },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: rgb(color.surfaceCard),
  },
  replyBarText: { flexShrink: 1, color: rgb(color.fgMuted), fontSize: 12 },
  replyBarClose: { color: rgb(color.accent), fontSize: 12 },
  errorText: { color: rgb(color.danger), fontSize: 12, paddingHorizontal: 16, paddingBottom: 4 },
  panel: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: rgb(color.surface),
    borderTopWidth: 1,
    borderTopColor: rgb(color.divider),
  },
  panelItem: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: rgb(color.surfaceSunken),
  },
  panelItemText: { color: rgb(color.fg), fontSize: 13 },
  panelBack: { paddingHorizontal: 8, paddingVertical: 6 },
  swatch: { width: 28, height: 28, borderRadius: radius.full },
  toolButton: {
    width: 36,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolButtonText: { color: rgb(color.accent), fontSize: 20, lineHeight: 22 },
  counter: {
    color: rgb(color.fgSubtle),
    fontSize: 11,
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
    paddingHorizontal: 16,
    paddingBottom: 2,
  },
  uploadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  uploadName: { flex: 1, color: rgb(color.fgMuted), fontSize: 12 },
  uploadTrack: {
    width: 120,
    height: 4,
    borderRadius: 2,
    backgroundColor: rgb(color.divider),
    overflow: 'hidden',
  },
  uploadFill: { height: 4, borderRadius: 2, backgroundColor: rgb(color.accent) },
  uploadPercent: { color: rgb(color.fgMuted), fontSize: 12, minWidth: 34, textAlign: 'right' },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: rgb(color.divider),
  },
  input: {
    flex: 1,
    // 高度由「一行文字 + 上下内边距」自然决定（实测 minHeight 在这个 multiline
    // 输入框上不生效，别写它，免得看起来像在控制高度其实没有）
    maxHeight: 120,
    // 显式行高：占位文字和正文的字形度量一向不完全一致，
    // 不写死的话空态和「刚打出第一个字」会差几个像素，看起来就是抖一下
    lineHeight: 20,
    color: rgb(color.fg),
    backgroundColor: rgb(color.surfaceSunken),
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  sendButton: {
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: radius.md,
    backgroundColor: rgb(color.accentFill),
  },
  sendText: { color: rgb(color.fgOnAccent), fontWeight: '600' },
});
