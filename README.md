# Nightcord Mobile（Expo）

Nightcord 的第三方 Android 客户端。当前是 **v1：可收可发的最小客户端**，
历史与鉴权由 `../relay/` 提供。

## 它现在能做什么

- 连自建中继，按 `seq` 收消息、回填历史、断线自动重连（带退避）；
- 发消息进本地 outbox，收到中继 `ack`/回声后清除；
- 把 SEKAI v2 富文本按其子集渲染（加粗/斜体/删除线/行内代码/mention/引用/占位符）；
- 消息到达时发本地通知，点通知 / 深链 `nightcordapp://room/<room>` 进入对应房间。

## 它现在**不能**做什么

- **没有常驻前台服务**：通知只在 App 进程存活期间可靠。锁屏久置后是否还能收到，
  取决于系统是否回收进程 —— 这是计划里 M4（自写 Kotlin Expo Module）要解决的。
- 不显示图片/音频/文件预览（只显示占位符）。
- 不处理 @提醒过滤、未读数、已读回执。

## 跑起来

前提：中继已启动并注册过一台设备（见 `../relay/README.md`）。

```bash
npm install
npx expo start          # 手机 Expo Go 扫码
```

在设置页填：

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
src/ui/*.tsx               会话页与设置页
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

## 下一步（M4）

1. 装 JDK 17/21（本机现在只有 JDK 27，Gradle 大概率不认）；
2. `ANDROID_HOME` 指向 `~/Android/Sdk`（现在指向 `/opt/android-sdk`，那里没有 platforms）；
3. `npx expo prebuild` 生成 `android/`；
4. 在 `modules/relay-service/` 写 Kotlin Expo Module：`FOREGROUND_SERVICE_TYPE_DATA_SYNC`
   前台服务 + OkHttp WebSocket + 原生层发通知 + 开机自启；
5. 用电量优化白名单引导页替换掉「通知只在 App 存活时可靠」这段说明。

## 许可

AGPL-3.0-only。分词器移植自 AGPL 的 `sekai-renderer.js`，衍生作品必须同协议公开。
