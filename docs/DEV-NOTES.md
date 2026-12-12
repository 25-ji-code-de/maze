# Maze 开发笔记

开发过程中踩过的坑、做过的取舍、以及和最初计划的偏差。不是用户文档，是写给（未来的）维护者看的杂记。

## 本地构建

环境已在本机配好：**JDK 17**（`/usr/lib/jvm/java-17-openjdk`）、**Android SDK**（`~/Android/Sdk`，platform 34/36.1/37.0）、**NDK 27.1.12297006**、**Gradle 9.4.1**。

```bash
./scripts/android.sh          # 同步原生配置 + Metro + 安装 + 启动
./scripts/android.sh build    # 只打 debug APK（android/app/build/outputs/apk/debug/）
./scripts/android.sh install  # 只安装到已连接设备
```

脚本会固定 `JAVA_HOME`/`ANDROID_HOME`——本机默认 JDK 是 27，Gradle 会直接拒绝运行。

`scripts/android.sh` 的所有入口和 `npm run android` 都会先执行
`expo prebuild --platform android --no-install --no-clean`，把 `app.json` 和图标同步到现有原生工程。
Expo 58 的 prebuild 默认会清理原生工程；显式 `--no-clean` 保留 Gradle / C++ 增量构建缓存，
不会主动触发 clean；是否重新编译仍由 Gradle / CMake 根据输入变化判断。
`android/` 被 Git 忽略；只拉取图标修复再直接跑 Gradle，会继续使用上一次生成的旧资源，
`gradle clean` 也不会从 `assets/` 重新生成它们。直接调用 Gradle 前需要手动执行同一条 prebuild 命令。
图标属于 APK 内的原生资源，更新后要重新打包并覆盖安装；重启 Metro 或刷新 JS 不会更新图标。

依据：[Expo CLI 的原生构建说明](https://docs.expo.dev/more/expo-cli/#compiling)确认原生目录存在时
`run:android` 不会自动再次 prebuild。官网 [CNG 文档](https://docs.expo.dev/workflow/continuous-native-generation/#clean)
对 clean 的默认值仍描述为显式启用；本项目安装的 CLI 帮助提供 `--no-clean`，源码以
`clean: !args['--no-clean']` 设置默认值，因此这里显式传参，避免依赖默认行为。

**首次构建实测**：7 分钟；磁盘占用 NDK 2.0G + `~/.gradle` 4.1G + 构建产物 1.4G。

默认只打 **arm64-v8a**（真机就是它），debug APK **49MB**；打全架构是 153MB，
其中 ~104MB 是手机的 x86 模拟器库。需要全架构时 `ANDROID_ALL_ABIS=1 ./scripts/android.sh build`。

## 这个网络环境下的坑

- **GitHub 不可达**，而 Gradle 分发包的下载会 307 重定向到 GitHub。已经手工把 `gradle-9.4.1-bin.zip` 从腾讯云镜像灌进 `~/.gradle/wrapper/dists/`，换机器时要么挂代理，要么照做。
- **Maven Central / dl.google.com 时通时断**（`Remote host terminated the handshake`）。`scripts/android.sh build|install` 会挂上 `scripts/gradle-mirrors.gradle` 走阿里云镜像；也可以给 Gradle 传代理：
  `GRADLE_OPTS="-Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=10808 -Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=10808"`。
- **NDK 是硬需求**：`newArchEnabled=false` 也照样要，配置阶段就会报 `[CXX1101]`。

## 改 Android 包名时的坑

RN autolinking 把包名缓存在 `android/build/generated/autolinking/autolinking.json`，
按 lockfile SHA 判断过期——**只改 `app.json` / `build.gradle` 不会让它重新生成**，
`gradle clean` 也不行（settings 插件阶段在 clean 之前读它）。改完包名要手动删掉
`android/build/generated/autolinking/` 再构建，否则生成的 `ReactNativeApplicationEntryPoint.java`
仍引用旧包名，编译直接失败。2026-11 从 `net.de5.nightcord.mobile` 迁到 `uk.nightcord.mobile` 时踩过。

## 与计划的偏差

计划里写的是 `expo-router`，实现改成「单屏状态切换 + `Linking` 处理深链」。
理由：expo-router 会拖进 `react-native-screens`/`reanimated`/`gesture-handler`
一整套 peer 依赖，而 v1 只有两个界面、一个深链入口，收益不抵版本风险。
后续要加多房间列表时再引入路由。

## OkHttp WebSocket：僵尸连接必须 cancel()，不能 close()（2026-11-09 事故）

**现象**：WiFi 抖动 + VPN 隧道没跟上，App 显示离线 ~20 分钟；系统网络其实早就恢复
（shell 里 curl 正常），但原生服务的重连一直没发生。

**根因**：静默看门狗和网络恢复回调都用 `socket.close(1000, reason)` 拆连接——
这是礼貌挥手，要等对端回 close 帧。黑洞连接上对端永远收不到，`onClosed`/`onFailure`
都不来，`link.socket` 引用不清，兜底线程（只重连 `socket == null` 的房间）和
`scheduleReconnect`（只在 onFailure/onClosed 里调）双双跳过它。最后靠 ping 写满
内核缓冲触发写失败才偶然复活。

**修法**：拆已判定死亡的连接一律 `socket.cancel()`（立即触发 onFailure → 清引用 →
重连），`close()` 只留给「正常说再见」的路径（停服务、换身份）。网络 `onAvailable`
时顺带把所有房间的 `attempt` 清零——旧网络上攒的指数退避不该拖住新网络的重连。
`UpstreamForegroundService` 和 `RelayForegroundService` 是同款缺陷，一起修了。

**验证**：WiFi 断电 30 秒再恢复，重连耗时从事故的 ~20 分钟降到恢复后 17 秒；
看门狗日志和 `socket failure: Socket closed` 终于成对出现。

## 语音每 5 分钟掉线 + 在线名单只增不减（2026-11-10 修复）

**现象**：加入语音后每隔几分钟无声掉线，重加入可能卡「需要操作」
（`voice:ticket` 回 `login_required`）；在线名单里离开的人不消失。

**根因**（两条都是「协议有生命周期、客户端没接」）：

1. **auth lease 只有 5 分钟**（backend `identity.ts` AUTH_LEASE_MS）。服务端
   `heartbeat` 只续 `expiresAt`，不续 `authUntil`；`authUntil` 只能凭新 ticket
   `renew` 续。上游 web 靠 `session:updated` → `renew()` 续命；移动端
   `manager.renew()` 零调用点，原生层也只有 `auth_required` 挨打后的被动换证——
   而语音掉线（membership 过期）和 ticket 拒签（session 过期）都不触发
   `auth_required`。每 5 分钟 lease 一到，membership 作废 → 掉语音。
2. 在线名单靠 `joined/quit` 增量维护，但**新 socket 建立时本地名单不清空**。
   服务端只在连接建立时重放全量名单；断开期间离开的人客户端永远收不到 quit，
   重连后旧条目和新重放叠在一起 → 只增不减。

**修法**：

1. 原生服务加 `leaseRenewer`：每 60 秒扫一遍，`authExpiresAt`（从 ready/session
   帧记录）剩余 <2 分钟的连接在同一条 socket 上发 `{type:'auth', accessToken}` 换证。
2. JS 侧 `UpstreamClient.onSessionUpdated()`：收到换证成功的 session 帧
   （`authExpiresAt > 0`）→ `VoiceSession` 里 `manager.renew()` 续约语音
   membership（renew 内部自校验 membership 和身份）。
3. 在线名单：JS `onopen` / 原生 `onOpen` 时清空该房间的 roster，
   服务端的 joined 重放随即重建一份全量名单。

## 上游剧透预览语义变更（2026-12-13，待同步）

`test/reply.test.ts` 的「引用文字提取与 nightcord 上游一致」现在是红的。原因不是 Maze 改坏，
是上游在 2026-12-11/12 改了三处渲染语义：

- `b319a3f mask formatted text inside unrevealed spoilers`
- `6b42aa6 keep code out of inline formatting`
- `1437cd9 size every sticker of a multi-line message the same`

差分对比里，上游对**未揭开**的剧透给出的纯文本是 `[剧透内容]`，Maze 仍是 `剧透`
（`src/sekai/reply.ts` 的提取 / `toPlainText`）。

这条测试会直接读 `../nightcord` 的上游源码，所以上游一 pull 就会变红，属于「跟着上游走」的信号，
不是本地回归。同步上游时一起处理：

1. `node --test test/reply.test.ts` 复现，确认差异出现在哪几条语料
2. 按上游 `js/renderer/text.js` 的新规则调整 Maze 的纯文本提取（剧透遮罩、代码不参与行内格式）
3. 跑全量 `npm test`，确认差分用例回到 200/200
