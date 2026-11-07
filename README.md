# Nightcord Mobile（Expo）

Nightcord 的第三方 Android 客户端。当前是 **v1：可收可发的最小客户端**。

两种连法，设置里切换：

- **直连官方后端**（默认）：手机直接连 `chat.nightcord.de5.net`，不需要自己的服务器。
  可以用 **SEKAI Pass 登录**换成账号身份，不登录则以访客身份进房间；
- **连自建中继**：连 `../relay/`（Shadow），由它代表一个账号去上游，
  历史归档、`seq`、设备凭据都在中继侧。

## 它现在能做什么

- 房间列表：一次订阅多个房间，带未读角标；被 @ 时角标变红并标 `@`；点进去才算已读；
- 直连官方后端：每房间一条 WebSocket，服务端重放最近 100 条历史，
  断线自动重连（带退避 + 静默检测）；「哪条是我发的」按消息里的 `user.id` 判，不靠昵称；
- SEKAI Pass 登录：PKCE，回调走手机本地回环（`http://localhost:53682/callback`），
  不需要任何服务器参与；token 由原生层持有并在后台自动续期；
- 或连自建中继：按中继的 `seq` 收消息、按游标回填历史；
- 发消息进本地 outbox，收到回声（中继还会额外给 `ack`）后清除；正文上限 256 字符，
  输入框到 200 字会显示计数；
- 把 SEKAI v2 富文本整套渲染出来：
  - 块级：图片（预占位、剧透遮罩、点击看大图）、贴纸、文件卡、音频卡、链接卡、
    回复卡（点一下滚到原消息）、代码块（lang/name/收起展开）；
  - 行内：mention（user/all/ai/role 四色）、format（剧透、按亮度补光的上色、
    truecolor）、markdown 全套（引用块/行内码/粗体/斜体/删除线/||剧透||/自动链接/换行）；
- 消息到达时发本地通知（可设为「全部消息」或「仅 @我」），点通知 / 深链 `nightcordapp://room/<room>` 进入对应房间；
- 会话里 @ 到自己的消息会高亮并标 `@你`。

## 它现在**不能**做什么

- **没有常驻前台服务**：通知只在 App 进程存活期间可靠。锁屏久置后是否还能收到，
  取决于系统是否回收进程 —— 这是计划里 M4（自写 Kotlin Expo Module）要解决的。
- 图片/贴纸走 expo-image 的磁盘缓存，但**没有**预下载，弱网下仍是一张张地加载。
- 音频只做卡片，点开交给系统播放器；不做上游那套 WebAudio 波形可视化。
- 没有 SEKAI Pass 登录（直连目前只有访客身份），因此也没有账号头像与昵称。
- 没有 @提醒过滤、已读回执（未读数与 @ 角标是本地算的）。

## 跑起来

前提：中继已启动并注册过一台设备（见 `../relay/README.md`）。

```bash
npm install
npx expo start          # 手机 Expo Go 扫码
```

### 一条深链完成配置

手机上逐字输入 64 位 token 很痛苦，用 `setup` 深链一次写入：

```bash
# standalone / development build
adb shell am start -a android.intent.action.VIEW \
  -d 'nightcordapp://setup?relay=<urlencode(中继地址)>&auth=<deviceId:token>&room=nightcord-test'

# Expo Go（没有自定义 scheme，走 exp:// 的 --/ 约定）
adb shell "am start -a android.intent.action.VIEW -d \
  'exp://127.0.0.1:8081/--/setup?relay=ws%3A%2F%2F127.0.0.1%3A8787%2Fv1%2Fws&auth=<deviceId%3Atoken>&room=nightcord-test' host.exp.exponent"
```

注意两点：`&` 必须由设备端 shell 的单引号包住（否则会被截断成后台命令）；setup 会把设备凭据带进 URL，只适合本机/局域网自用。

也可以照旧在设置页填：

| 字段 | 例子 |
|---|---|
| 中继地址 | `ws://192.168.1.10:8787/v1/ws`（局域网）或 `wss://relay.example.com/v1/ws` |
| 设备凭据 | `deviceId:token`，relay 的 `scripts/register.mjs` 输出里的 `auth:` 那一行 |
| 房间 | `nightcord-default` 或 64 位 hex 私聊房 |

**Expo Go 里能验证**：连接、收发、历史回填、前台通知。
**必须 development build**：任何原生能力（前台服务、原生 WS、通知渠道定制）。

## 目录

```
App.tsx                    根组件：设置加载、深链、通知点开
src/config.ts              设置读写与凭据解析
src/db.ts                  expo-sqlite：messages / outbox / kv
src/store.ts               useSyncExternalStore 的极简状态容器
src/net/relay-ws.ts        中继 WS 客户端（鉴权/订阅/心跳/退避/outbox）
src/net/rest.ts            历史回填与 WireMessage 类型
src/notify/index.ts        本地通知与前台抑制
src/sekai/tokenize.ts      从网页端 sekai-renderer.js 移植的分词器
src/sekai/render.tsx       RN 渲染子集
src/sekai/mention.ts       「这条在 @ 我吗」：Mention token + 纯文本 @
src/ui/*.tsx               房间列表、会话页、设置页
test/tokenize.test.ts      分词器单测（含与原版的差分对比）
```

## 与计划的偏差

计划里写的是 `expo-router`，实现改成「单屏状态切换 + `Linking` 处理深链」。
理由：expo-router 会拖进 `react-native-screens`/`reanimated`/`gesture-handler`
一整套 peer 依赖，而 v1 只有两个界面、一个深链入口，收益不抵版本风险。
后续要加多房间列表时再引入路由。

## 验证

```bash
node --test test/*.test.ts     # 分词器：28 个用例，含与网页端逐 token 差分
npx tsc --noEmit               # 类型检查
npx expo export --platform android --output-dir /tmp/nc-export   # 打包验证
```

### 在真机上实测过的（SOG06 + Expo Go 58.0.5，USB + adb reverse）

| 项 | 结果 |
|---|---|
| Metro 打包 / 冷启动 | 通过（816 modules） |
| `setup` 深链写入设置并持久化 | 通过 |
| 连接中继、状态「在线」 | 通过 |
| 历史回填（中继影子库 100 条） | 通过，按 seq 升序、自动滚到底 |
| 上游实时消息（从电脑以另一台设备发送） | 通过，3 秒内出现在列表 |
| 本地通知（`__DEV__` 测试按钮） | 通过，横幅显示标题与正文 |
| 中继重启后自动重连 + 重新订阅 | 通过（退避后 25 秒内恢复） |
| 后台收消息（Expo Go） | 失败：进程被冻结，JS 不处理帧 → 无通知。这是 M4 存在的理由 |
| **后台收消息（dev build + 原生服务）** | **通过**：App 退到后台、屏幕熄灭时，原生服务自己收到并弹出通知（`channel=relay_messages`，标题=发送者） |
| **锁屏时收通知** | **通过**：`KEYCODE_SLEEP` 后从外部身份发消息，通知照常产生 |
| **点通知回房间** | **通过**：`nightcordapp://room/<room>?seq=<n>` 直接进 `nightcord-test` 并滚到底，@ 到的消息带 `@你` 高亮 |
| 前台服务常驻通知 | 通过：`isForeground=true`, `foregroundId=1001`, `foregroundServiceType=dataSync` |
| 中继重启后自动重连（原生） | 通过：服务指数退避重连并重新 `sub` |

未验证：在手机上手动输入并发送（自动化输入被中文输入法的组合态卡住，`TextInput` 拿不到内容）。
relay 侧的发送路径由 `relay/test/relay.test.mjs` 覆盖（ack + self 回声 + 双设备广播）。

## 本地构建（M4 前置已就绪）

环境已在本机配好：**JDK 17**（`/usr/lib/jvm/java-17-openjdk`）、**Android SDK**（`~/Android/Sdk`，platform 34/36.1）、**NDK 27.1.12297006**、**Gradle 9.4.1**。

```bash
./scripts/android.sh          # = npx expo run:android（Metro + 安装 + 启动）
./scripts/android.sh build    # 只打 debug APK（android/app/build/outputs/apk/debug/）
./scripts/android.sh install  # 只安装到已连接设备
```

脚本会固定 `JAVA_HOME`/`ANDROID_HOME`——本机默认 JDK 是 27，Gradle 会直接拒绝运行。

**首次构建实测**：7 分钟；磁盘占用 NDK 2.0G + `~/.gradle` 4.1G + 构建产物 1.4G。

默认只打 **arm64-v8a**（真机就是它），debug APK **49MB**；打全架构是 153MB，
其中 ~104MB 是手机的 x86 模拟器库。需要全架构时 `ANDROID_ALL_ABIS=1 ./scripts/android.sh build`。

### 这个网络环境下的坑

- **GitHub 不可达**，而 Gradle 分发包的下载会 307 重定向到 GitHub。已经手工把 `gradle-9.4.1-bin.zip` 从腾讯云镜像灌进 `~/.gradle/wrapper/dists/`，换机器时要么挂代理，要么照做。
- **Maven Central / dl.google.com 时通时断**（`Remote host terminated the handshake`）。`scripts/android.sh build|install` 会挂上 `scripts/gradle-mirrors.gradle` 走阿里云镜像；也可以给 Gradle 传代理：
  `GRADLE_OPTS="-Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=10808 -Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=10808"`。
- **NDK 是硬需求**：`newArchEnabled=false` 也照样要，配置阶段就会报 `[CXX1101]`。

## 上游变动与客户端的关系

2026-11 Nightcord 把后端从 Cloudflare 公共 demo 换成了自己的
`chat.nightcord.de5.net`，并要求先换访客 cookie 才能收帧。

直连模式把这件事做到了手机端，实现见 `src/net/upstream-ws.ts` / `guest-session.ts`，
协议以仓库里 `../nightcord/backend/src/chat.ts` 为准：

- 先 `POST /api/guest/session` 拿 `__Host-nightcord_guest`；
- 握手头带 `origin` + 这条 cookie（缺 cookie 时握手会成功但**永远零帧**，最难排查）；
- 首帧 `{name}`；服务端先重放历史、再发 `{ready}`；
- 消息帧带完整 `user` profile，所以 self 判定用 `user.id`；
- 没有 ack、没有 seq：重连重放会把自己的消息带回来，不需要「未确认」状态。

连中继时这些全部由 `relay/` 处理，手机只连 `ws://…/v1/ws`。

### 为什么 token 放在原生层

上游的 auth lease 只有 **5 分钟**（`backend/src/identity.ts` 的 `AUTH_LEASE_MS`），到点必须
换 token；而 refresh token **每次刷新都轮换**，旧的立刻失效。这两条加起来意味着凭据只能有
一个持有者，而且必须在 JS 被挂起时也能刷新——所以 `SekaiPass.kt` 独占凭据，
JS 只是「打开浏览器、等结果」的薄壳。凭据落在应用私有目录，不进日志、不回显全文。

## 下一步（M4 剩余部分）

1. 在 `modules/relay-service/` 写 Kotlin Expo Module：`FOREGROUND_SERVICE_TYPE_DATA_SYNC`
   前台服务 + OkHttp WebSocket + 原生层发通知 + 开机自启；
2. 用电量优化白名单引导页替换掉「通知只在 App 存活时可靠」这段说明；
3. 插上手机跑 `./scripts/android.sh`，验证锁屏 10 分钟仍能收到通知。

## 上游怪癖（Quirks）

上游有些行为看着像 bug，但确实是设计如此（比如 AI 人设的回复是以人类自己的身份发出的）。
Maze 必须怎么应对、以及每条的源码/实机证据，都记在 [`docs/QUIRKS.md`](docs/QUIRKS.md)。
改渲染或发送逻辑之前先看一眼，能省掉一轮误判。

## 许可

AGPL-3.0-only。分词器移植自 AGPL 的 `sekai-renderer.js`，衍生作品必须同协议公开。
