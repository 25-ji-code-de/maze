#!/usr/bin/env bash
#
# Nightcord Relay - 第三方客户端（Expo）
# Copyright (C) 2026 The 25-ji-code-de Team
# SPDX-License-Identifier: AGPL-3.0-only
#
# 安卓构建入口。固定 JDK / SDK 路径，避免默认的 JDK 27 让 Gradle 直接罢工。
#
#   ./scripts/android.sh            # 等同 npx expo run:android（会启动 Metro、安装、拉起）
#   ./scripts/android.sh build      # 只打 debug APK
#   ./scripts/android.sh install    # 只安装到已连接设备
#
# 依赖解析走不通时（Maven Central / dl.google.com 在这个网络下时通时断），
# build/install 子命令会自动挂上 scripts/gradle-mirrors.gradle。

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JDK="${JAVA_HOME_OVERRIDE:-/usr/lib/jvm/java-17-openjdk}"
SDK="${ANDROID_HOME_OVERRIDE:-$HOME/Android/Sdk}"

if [[ ! -x "$JDK/bin/java" ]]; then
  echo "找不到 JDK 17：$JDK（用 JAVA_HOME_OVERRIDE 指一个）" >&2
  exit 1
fi
if [[ ! -d "$SDK/platforms" ]]; then
  echo "ANDROID_HOME 里没有 platforms：$SDK（用 ANDROID_HOME_OVERRIDE 指一个）" >&2
  exit 1
fi

export JAVA_HOME="$JDK"
export ANDROID_HOME="$SDK"
export ANDROID_SDK_ROOT="$SDK"

cd "$ROOT"

case "${1:-run}" in
  build)
    shift
    cd android
    exec ./gradlew :app:assembleDebug -I ../scripts/gradle-mirrors.gradle "$@"
    ;;
  install)
    shift
    cd android
    exec ./gradlew :app:installDebug -I ../scripts/gradle-mirrors.gradle "$@"
    ;;
  run | *)
    exec npx expo run:android "$@"
    ;;
esac
