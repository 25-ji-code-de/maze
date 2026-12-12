/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 的 Image：预占位、剧透遮罩、加载失败占位、点击看大图。
 * 缓存交给 expo-image（Glide/SDWebImage 的磁盘缓存），
 * cachePolicy="memory-disk" 让同一张图只下一次；recyclingKey 保证换 URL 时不会
 * 复用上一张的缓存槽。
 */

import { Image } from 'expo-image';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { alpha, color, radius, rgb, space, text, useStyles } from '../../ui/theme';
import { IMAGE_PLACEHOLDER_HEIGHT, IMAGE_PLACEHOLDER_WIDTH, imageBox } from '../layout';
import { descBool, resolveResource } from '../resolve';

export function SekaiImage({
  payload,
  desc,
}: {
  payload: string;
  desc: Record<string, string>;
}) {
  const styles = useStyles(createStyles);
  const url = resolveResource(payload, 'image');
  const alt = desc.alt || desc.name || '';
  const spoiler = descBool(desc, 'spoiler');

  const [revealed, setRevealed] = useState(!spoiler);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [intrinsic, setIntrinsic] = useState<{ w: number; h: number } | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);

  // 有 w/h 就按上游的盒子上限算；没有就等图片自己报尺寸，先占一块横屏
  const box = imageBox(desc.w, desc.h) ?? imageBox(intrinsic?.w, intrinsic?.h);
  const frame = box
    ? { width: box.width, height: box.height }
    : { width: IMAGE_PLACEHOLDER_WIDTH, height: loaded ? undefined : IMAGE_PLACEHOLDER_HEIGHT };

  const onPress = () => {
    // 剧透图第一次点只揭开，不开大图（与上游 capture 阶段的行为一致）
    if (!revealed) {
      setRevealed(true);
      return;
    }
    if (url) setViewerOpen(true);
  };

  return (
    <View style={styles.wrapper}>
      <Pressable
        onPress={onPress}
        style={[styles.frame, frame, box && box.large ? styles.large : styles.small]}
        accessibilityRole="imagebutton"
        accessibilityLabel={alt || '图片'}
      >
        {failed ? (
          <View style={styles.broken}>
            <Text style={styles.brokenIcon}>⚠️</Text>
            <Text style={styles.brokenText}>图片加载失败</Text>
          </View>
        ) : (
          <Image
            source={url}
            style={styles.image}
            contentFit="contain"
            cachePolicy="memory-disk"
            recyclingKey={url}
            // 剧透未揭开时不要提前把图取回来：遮罩是给眼睛看的，不是给缓存看的
            transition={150}
            onLoad={(event) => {
              setLoaded(true);
              const source = event.source;
              if (source && source.width > 0 && source.height > 0) {
                setIntrinsic({ w: source.width, h: source.height });
              }
            }}
            onError={() => setFailed(true)}
          />
        )}
        {!revealed ? (
          <View style={styles.veil}>
            <Text style={styles.veilText}>剧透 · 点击查看</Text>
          </View>
        ) : null}
      </Pressable>

      {alt ? <Text style={styles.caption}>{alt}</Text> : null}

      <Modal
        visible={viewerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setViewerOpen(false)}
      >
        <Pressable style={styles.viewer} onPress={() => setViewerOpen(false)}>
          <Image
            source={url}
            style={styles.viewerImage}
            contentFit="contain"
            cachePolicy="memory-disk"
            recyclingKey={url}
          />
          {alt ? <Text style={styles.viewerCaption}>{alt}</Text> : null}
        </Pressable>
      </Modal>
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
  wrapper: { alignSelf: 'flex-start', marginVertical: space.sm },
  frame: {
    backgroundColor: rgb(color.scrim, 0.25),
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  large: { maxWidth: '100%' },
  small: { maxWidth: '100%' },
  image: { width: '100%', height: '100%' },
  broken: {
    flex: 1,
    minHeight: 72,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    paddingHorizontal: space.lg,
  },
  brokenIcon: { fontSize: 18 },
  brokenText: { color: rgb(color.fgMuted), fontSize: text.label },
  veil: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: rgb(color.surfaceRaised, 0.96),
  },
  veilText: { color: rgb(color.fgMuted), fontSize: text.label },
  caption: {
    color: rgb(color.fgMuted),
    fontSize: text.label,
    marginTop: space.xs,
    maxWidth: 400,
  },
  viewer: {
    flex: 1,
    backgroundColor: rgb(color.scrim, alpha.scrim),
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  viewerImage: { width: '100%', height: '82%' },
  viewerCaption: { color: rgb(color.fgMuted), fontSize: text.sm, marginTop: space.lg },
});
}
