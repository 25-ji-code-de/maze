/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * react-native-webrtc → src/voice/types.ts 的适配层。
 *
 * 只在这里接触第三方库：manager 只认注入接口，测试替身和本适配器可以互换。
 * 已知差异都收在这一层：
 *   - setVolume 是库的非标扩展（_setVolume），远端轨道才有效
 *   - createOffer/Answer 返回 RTCSessionDescription，结构上就是 {type, sdp}
 *   - 事件系统是 EventTarget，回调签名比我们的 (event: never) => void 宽，靠 cast 收窄
 */

import { PermissionsAndroid, Platform } from 'react-native';
import { mediaDevices as rnMediaDevices, RTCPeerConnection } from 'react-native-webrtc';
import type {
  MediaDevicesLike,
  PeerConnectionLike,
  PlaybackFactory,
  SessionDescription,
  TransceiverLike,
} from './types.ts';

type IceServersConfig = { iceServers?: unknown[] };

export function createPeerFactory(): (config: IceServersConfig) => PeerConnectionLike {
  return (config) => {
    // 库自带的 RTCConfiguration 形状与 DOM lib 的不兼容（私有字段），别细抠
    const pc = new RTCPeerConnection(config as never);
    return {
      get connectionState() {
        return pc.connectionState;
      },
      get iceGatheringState() {
        return pc.iceGatheringState;
      },
      get signalingState() {
        return pc.signalingState;
      },
      get localDescription() {
        const description = pc.localDescription;
        // 库的 RTCSessionDescription 带私有字段，结构上映射成裸 {type, sdp}
        return description?.type
          ? { type: description.type as SessionDescription['type'], sdp: description.sdp }
          : null;
      },
      setConfiguration: (next) => {
        pc.setConfiguration(next as never);
      },
      setRemoteDescription: (description) => pc.setRemoteDescription(description as never),
      setLocalDescription: (description) => pc.setLocalDescription(description as never),
      createOffer: () => pc.createOffer().then((d) => ({ type: d.type, sdp: d.sdp })),
      createAnswer: () => pc.createAnswer().then((d) => ({ type: d.type, sdp: d.sdp })),
      addTransceiver: (track, init) =>
        pc.addTransceiver(track as never, init as never) as unknown as TransceiverLike,
      close: () => pc.close(),
      addEventListener: (type, listener) => {
        pc.addEventListener(type, listener as never);
      },
      removeEventListener: (type, listener) => {
        pc.removeEventListener(type, listener as never);
      },
    };
  };
}

export const mediaDevices: MediaDevicesLike = {
  getUserMedia: (constraints) =>
    rnMediaDevices.getUserMedia(constraints as never) as Promise<never>,
  enumerateDevices: async () => {
    const devices = (await rnMediaDevices.enumerateDevices()) as {
      kind?: string;
      deviceId?: string;
      label?: string;
    }[];
    return devices.map((device) => ({
      kind: String(device.kind ?? ''),
      deviceId: String(device.deviceId ?? ''),
      label: String(device.label ?? ''),
    }));
  },
};

/**
 * 远端音频由原生层自动播放，句柄只负责音量。
 * dispose 是 no-op：轨道归 SFU 会话管，订阅重建时服务端会关旧轨。
 */
export const playbackFactory: PlaybackFactory = (track) => ({
  setVolume: (volume) => {
    (track as { _setVolume?: (value: number) => void })._setVolume?.(volume);
  },
  dispose: () => {},
});

/** 开麦前调。Android 12+ 上 PermissionsAndroid 会弹系统框；iOS 由 getUserMedia 触发。 */
export async function requestMicrophonePermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
      title: '麦克风权限',
      message: 'Nightcord 语音需要访问麦克风。',
      buttonPositive: '允许',
      buttonNegative: '拒绝',
    });
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}
