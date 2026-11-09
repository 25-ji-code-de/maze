/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 渲染器里那几个 24×24 的线稿图标，路径逐条抄自上游 sekai-renderer.js
 * （getFileIcon / renderFile / renderReply）。上游用的是 inline SVG + currentColor，
 * 这里换成 react-native-svg，颜色从外面传。
 */

import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';
import { rgb, color as themeColor } from '../../ui/theme';

type IconProps = {
  size?: number;
  color?: string;
};

function Frame({ size = 24, color, children }: IconProps & { children: React.ReactNode }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color ?? rgb(themeColor.fgMuted)}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </Svg>
  );
}

export function AudioIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Path d="M9 18V5l12-2v13" />
      <Circle cx="6" cy="18" r="3" />
      <Circle cx="18" cy="16" r="3" />
    </Frame>
  );
}

export function ImageIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <Circle cx="8.5" cy="8.5" r="1.5" />
      <Polyline points="21 15 16 10 5 21" />
    </Frame>
  );
}

export function FileIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <Polyline points="13 2 13 9 20 9" />
    </Frame>
  );
}

export function CodeIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Polyline points="16 18 22 12 16 6" />
      <Polyline points="8 6 2 12 8 18" />
    </Frame>
  );
}

export function ArchiveIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Polyline points="21 8 21 21 3 21 3 8" />
      <Rect x="1" y="3" width="22" height="5" />
      <Line x1="10" y1="12" x2="14" y2="12" />
    </Frame>
  );
}

/** 文件卡右侧的下载箭头。 */
export function DownloadIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <Polyline points="7 10 12 15 17 10" />
      <Line x1="12" y1="15" x2="12" y2="3" />
    </Frame>
  );
}

/** 语音开关的耳机图标（路径抄自上游 voice-ui.js 的 voice-trigger）。 */
export function HeadsetIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Path d="M3 14v-3a9 9 0 0 1 18 0v3" />
      <Rect x="3" y="12" width="4" height="8" rx="2" />
      <Rect x="17" y="12" width="4" height="8" rx="2" />
    </Frame>
  );
}

/** 语音成员行的麦克风图标。 */
export function MicIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Path d="M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z" />
      <Path d="M6 11a6 6 0 0 0 12 0" />
      <Path d="M12 17v4" />
    </Frame>
  );
}

/** 静音状态麦克风（在 MicIcon 上加一条斜杠）。 */
export function MicOffIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <Path d="M3 3l18 18" />
      <Path d="M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-.5 1.7M15 11V6a3 3 0 0 0-5.1-2.1" />
      <Path d="M17.8 11.5a6 6 0 0 1-1.2 3.4M6.5 6.8A6 6 0 0 0 6 11" />
      <Path d="M12 17v4" />
    </Frame>
  );
}

/** 回复卡左侧的回复箭头（上游是实心 fill，不是线稿）。 */
export function ReplyIcon({ size = 12, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color ?? rgb(themeColor.accent)}>
      <Path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" stroke="none" />
    </Svg>
  );
}

/**
 * 规范 §4.4 的表：图标 SHOULD 按 MIME 挑，而不是扩展名。
 * 拿不到 MIME（空串 / octet-stream）时再退回扩展名，这样老消息也不会丢图标。
 */
export function iconForMime(
  mime: string,
  ext: string,
): (props: IconProps) => React.ReactElement {
  const type = mime.toLowerCase().split(';')[0].trim();
  if (type.startsWith('audio/')) return AudioIcon;
  if (type.startsWith('image/')) return ImageIcon;
  if (type === 'application/pdf') return FileIcon;
  if (type === 'application/zip' || /^application\/x-.*compressed$/.test(type)) return ArchiveIcon;
  if (type.startsWith('text/') || type === 'application/json' || type === 'application/javascript') {
    return CodeIcon;
  }
  if (!type || type === 'application/octet-stream') return iconForExtension(ext);
  return FileIcon;
}

/** 按扩展名挑图标，与上游 getFileIcon 的分类逐条一致。 */
export function iconForExtension(ext: string): (props: IconProps) => React.ReactElement {
  const lower = ext.toLowerCase();
  if (['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'].includes(lower)) return AudioIcon;
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'].includes(lower)) return ImageIcon;
  if (['json', 'js', 'html', 'css', 'py', 'cpp', 'c', 'java', 'ts', 'txt', 'md'].includes(lower)) {
    return CodeIcon;
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(lower)) return ArchiveIcon;
  return FileIcon;
}
