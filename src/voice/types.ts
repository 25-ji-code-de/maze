/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * 语音频道的平台抽象层。
 *
 * 浏览器版（nightcord/voice-manager.js）直接吃 Web API；Maze 跑在 Hermes 上，
 * 由 react-native-webrtc 提供 RTCPeerConnection。两边 API 形状几乎一致，
 * 但差集必须收在这个文件里注入（见 VoiceManagerDeps）：
 *   - 没有 WebAudio：静音保活（constant source）那套不可移植，换冷启停
 *   - 没有 <audio> 元素：远端音频由原生层自动播放，音量走 track.setVolume
 *   - 没有 autoplay 策略：不需要 enablePlayback/playbackBlocked
 */

export type SessionDescription = {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp: string;
};

export interface RtpSenderLike {
  replaceTrack(track: MediaStreamTrack | null): Promise<void>;
  getParameters(): { encodings?: { maxBitrate?: number }[] };
  setParameters(parameters: { encodings?: { maxBitrate?: number }[] }): Promise<void>;
}

export interface TransceiverLike {
  mid: string | null;
  sender: RtpSenderLike;
  setCodecPreferences?(codecs: { mimeType: string }[]): void;
}

export interface MediaStreamTrack {
  enabled: boolean;
  readonly readyState: 'live' | 'ended';
  stop(): void;
  /** react-native-webrtc 扩展：远端轨道的播放音量。 */
  setVolume?(volume: number): void;
  addEventListener(type: 'ended', listener: () => void): void;
  removeEventListener?(type: 'ended', listener: () => void): void;
}

export interface MediaStreamLike {
  getAudioTracks(): MediaStreamTrack[];
}

export interface MediaDeviceInfoLike {
  kind: string;
  deviceId: string;
  label: string;
}

export interface MediaDevicesLike {
  getUserMedia(constraints: { audio: true | Record<string, unknown>; video?: false }): Promise<MediaStreamLike>;
  enumerateDevices?(): Promise<MediaDeviceInfoLike[]>;
}

export type PeerEventType =
  | 'track'
  | 'connectionstatechange'
  | 'icegatheringstatechange'
  | 'signalingstatechange';

export interface PeerConnectionLike {
  readonly connectionState: 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';
  readonly iceGatheringState: 'new' | 'gathering' | 'complete';
  readonly signalingState: string;
  readonly localDescription: SessionDescription | null;
  setConfiguration(config: { iceServers?: unknown[] }): void;
  setRemoteDescription(description: SessionDescription): Promise<void>;
  setLocalDescription(description?: SessionDescription): Promise<void>;
  createOffer(): Promise<SessionDescription>;
  createAnswer(): Promise<SessionDescription>;
  addTransceiver(track: MediaStreamTrack, init: { direction: 'sendonly' }): TransceiverLike;
  close(): void;
  addEventListener(type: PeerEventType, listener: (event: never) => void): void;
  removeEventListener(type: PeerEventType, listener: (event: never) => void): void;
}

export interface TrackEventLike {
  track: MediaStreamTrack;
  transceiver: { mid: string | null };
}

/**
 * 一个远端成员的播放句柄。浏览器版是 <audio> 元素 + volumes 映射；
 * RN 上 react-native-webrtc 自动播远端音，音量挂到轨道上，生命周期只剩 dispose。
 */
export interface PlaybackLike {
  setVolume(volume: number): void;
  dispose(): void;
}

export type PlaybackFactory = (track: MediaStreamTrack, memberId: string) => PlaybackLike;

export interface VoiceManagerDeps {
  /** 例如 https://chat.nightcord.de5.net */
  base: string;
  room: string;
  /** 当前用户 id：guest:<uuid> 或 sekai:<id>。登录态变化后由集成层更新 deps 再重 join。 */
  identity: string;
  authenticated: boolean;
  /** 语音 REST 的 Origin 头：浏览器靠隐式携带，RN 必须显式带，否则被上游 403 */
  origin?: string;
  /** 经文字聊天 WS 拿 voice ticket（voice:ticket 帧的往返）。reject 时带 code。 */
  ticket: () => Promise<string>;
  fetchImpl?: typeof fetch;
  peerFactory: (config: { iceServers?: unknown[] }) => PeerConnectionLike;
  mediaDevices?: MediaDevicesLike;
  playbackFactory?: PlaybackFactory;
}
