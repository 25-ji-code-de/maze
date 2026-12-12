/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 的 Files。上游按 MIME 分流：audio/* 且有 title → 音乐卡（调音台外壳），
 * audio/* → 简易播放器，其余 → 文件卡。
 *
 * 这里按计划只做静态卡片（播放器留到以后）：音频卡可点击用系统播放器打开，
 * 不做上游那套 WebAudio 波形可视化。
 */

import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, rgb, space, text, useStyles } from '../../ui/theme';
import { fileSizeLabel, formatTime } from '../format';
import { resolveResource } from '../resolve';
import { SekaiImage } from './SekaiImage';
import { AudioIcon, DownloadIcon, iconForMime } from './icons';

function open(url: string): void {
  if (!url) return;
  void Linking.openURL(url).catch(() => undefined);
}

export type FileDesc = Record<string, string>;

/** audio/* 有 title → 音乐卡；audio/* 无 title → 音频卡；其余 → 文件卡。 */
export function SekaiFiles({ payload, desc }: { payload: string; desc: FileDesc }) {
  const styles = useStyles(createStyles);
  const url = resolveResource(payload, 'file');
  const mime = (desc.type || 'application/octet-stream').toLowerCase();
  const name = desc.name || 'file';
  const size = fileSizeLabel(desc.size);

  // 规范 §4.4 的分流表：image/* 直接出预览（它建议「考虑改用 Image 类型」，
  // 但既然客户端按 MIME 就能判断，给个预览比给个文件卡有用）；
  // video/* 规范写的是「播放器（将来）」，这里不做播放器，只标注成视频。
  if (mime.startsWith('image/')) {
    return <SekaiImage payload={url} desc={{ alt: name }} />;
  }

  if (mime.startsWith('audio/')) {
    return (
      <SekaiAudioCard
        url={url}
        title={desc.title || name}
        artist={desc.artist || ''}
        album={desc.album || ''}
        duration={desc.duration}
        size={size}
      />
    );
  }

  const ext = name.split('.').pop() ?? '';
  const Icon = iconForMime(mime, ext);
  const kind = mime.startsWith('video/') ? '视频' : ext ? ext.toUpperCase() : '文件';
  const meta = [kind, size].filter(Boolean).join(' · ');

  return (
    <Pressable style={styles.fileCard} onPress={() => open(url)}>
      <View style={styles.fileIcon}>
        <Icon size={24} color={rgb(color.accent)} />
      </View>
      <View style={styles.fileDetails}>
        <Text style={styles.fileName} numberOfLines={1} ellipsizeMode="middle">
          {name}
        </Text>
        <Text style={styles.fileMeta}>{meta}</Text>
      </View>
      <View style={styles.fileAction}>
        <DownloadIcon size={20} color={rgb(color.fgMuted)} />
      </View>
    </Pressable>
  );
}

/** 音频/音乐卡。点击交给系统播放器，App 内不做解码。 */
export function SekaiAudioCard({
  url,
  title,
  artist,
  album,
  duration,
  size,
}: {
  url: string;
  title: string;
  artist: string;
  /** 规范 §4.4 的 album，只有音乐类型会带 */
  album?: string;
  duration?: string;
  size?: string;
}) {
  const styles = useStyles(createStyles);
  const durationLabel = formatTime(duration);
  const subtitle = [artist, album, durationLabel || size].filter(Boolean).join(' · ');

  return (
    <Pressable style={styles.audioCard} onPress={() => open(url)}>
      <View style={styles.audioPlay}>
        <AudioIcon size={20} color={rgb(color.fgOnAccent)} />
      </View>
      <View style={styles.audioDetails}>
        <Text style={styles.audioTitle} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? <Text style={styles.audioMeta}>{subtitle}</Text> : null}
      </View>
      <Text style={styles.audioAction}>打开</Text>
    </Pressable>
  );
}

function createStyles() {
  return StyleSheet.create({
  fileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.lg,
    alignSelf: 'flex-start',
    maxWidth: 340,
    marginVertical: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: rgb(color.surfaceCard),
    borderRadius: radius.md,
  },
  fileIcon: { width: 32, alignItems: 'center' },
  fileDetails: { flexShrink: 1 },
  fileName: { color: rgb(color.fg), fontSize: text.md },
  fileMeta: { color: rgb(color.fgMuted), fontSize: text.label, marginTop: 2, fontVariant: ['tabular-nums'] },
  fileAction: { marginLeft: space.sm },

  audioCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.lg,
    alignSelf: 'flex-start',
    maxWidth: 340,
    marginVertical: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: rgb(color.surfaceCard),
    borderRadius: radius.md,
  },
  audioPlay: {
    width: 36,
    height: 36,
    borderRadius: radius.full,
    backgroundColor: rgb(color.accentFill),
    alignItems: 'center',
    justifyContent: 'center',
  },
  audioDetails: { flexShrink: 1 },
  audioTitle: { color: rgb(color.fg), fontSize: text.md, fontWeight: '600' },
  audioMeta: { color: rgb(color.fgMuted), fontSize: text.label, marginTop: 2, fontVariant: ['tabular-nums'] },
  audioAction: { color: rgb(color.accent), fontSize: text.sm, marginLeft: space.sm },
});
}
