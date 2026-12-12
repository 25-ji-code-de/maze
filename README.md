# Maze

Nightcord 的第三方 Android 客户端（Expo / React Native）。当前是 **v2：带常驻通知的完整客户端**。

Maze 是 [Shadow](../relay/) 的另一半：那边是中继服务器，这边是装进你口袋的 App。
Shadow 的 README 说它自己「说不好能做什么」；Maze 的目标倒是一直很明确——
让你在手机上用 Nightcord，而且消息来了会响。

名字是跟着 Shadow 起的。迷宫配影子，很合理吧。（行吧，其实先有的名字，后想的人设。）

两种连法，设置里切换：

- **直连官方后端**（默认）：手机直接连 `chat.nightcord.de5.net`，不需要自己的服务器。
  可以用 **SEKAI Pass 登录**换成账号身份，不登录则以访客身份进房间；
- **连自建中继**：连 Shadow，由它代表一个账号去上游，
  历史归档、`seq`、设备凭据都在中继侧。

## 它现在能做什么

- **三栏主界面**：公开频（房间大厅）/ 私信 / 好友，左右滑动或点底部导航切换，三栏状态各自保留；
- **房间大厅**：官方频道、公开房间（分页）、我的房间；点公开房间先确认再加入，支持邀请链接与房间 id；
- **用户房（ManagedRoom）**：文本收发、历史分页、在线人数、显示规则确认、离开房间；
- 已订阅的旧房间：一次订阅多个房间，带未读角标；被 @ 时角标变红并标 `@`；点进去才算已读；
- 直连官方后端：每房间一条 WebSocket，服务端重放最近 100 条历史，
  断线自动重连（带退避 + 静默检测）；「哪条是我发的」按消息里的 `user.id` 判，不靠昵称；
- SEKAI Pass 登录：PKCE，回调走包名深链（`uk.nightcord.mobile://oauth/callback`，
  IdP 不认自定义 scheme、接受包名写法），不需要任何服务器参与；token 由原生层持有并在后台自动续期；
- 或连自建中继：按中继的 `seq` 收消息、按游标回填历史；
- 发消息进本地 outbox，收到回声（中继还会额外给 `ack`）后清除；正文上限 256 字符
  （输入框硬限制 `maxLength`；语法糖转换超限时给出报错提示，宁可少转也不让整条发不出去）；
- 把 SEKAI v2 富文本整套渲染出来：
  - 块级：图片（预占位、剧透遮罩、点击看大图）、贴纸、文件卡、音频卡、链接卡、
    回复卡（点一下滚到原消息）、代码块（lang/name/收起展开）；
  - 行内：mention（user/all/ai/role 四色）、format（剧透、按亮度补光的上色、
    truecolor）、markdown 全套（引用块/行内码/粗体/斜体/删除线/||剧透||/自动链接/换行）；
- 消息到达时发本地通知（可设为「全部消息」或「仅 @我」），点通知 / 深链 `nightcordapp://room/<room>` 进入对应房间；
- 会话里 @ 到自己的消息会高亮并标 `@你`；
- development build 下由原生前台服务保活（中继、直连各一个 `dataSync` 服务）：
  退到后台、锁屏都能收通知，点通知直接深链回房间；
- 会话页可看在线成员名单（原生层维护，随上游 presence 更新）；
- **私信**：会话列表（全部 / 请求 / 已隐藏）、线程内拒收/隐藏、好友栏发起私信；
- **好友**：我的好友 / 好友请求 / 添加好友，按昵称、@用户名或完整 ID 搜索；
- 设置分二级菜单：连接与账号、通知、外观、开发设置（测试通知 / 强制重连 / 诊断）。

## 它现在**不能**做什么

这份列表和上面那份同样重要，请先读这个再决定要不要装：

- **开机不自启**：重启手机后需要手动打开一次 App，之后靠 `START_STICKY` 保活。
  manifest 里还没有 boot receiver。
- **用户房没有后台通知**：ManagedRoom 只有 JS WebSocket，退到后台就断（旧房间走原生前台服务）。
- **用户房页面还是最小实现**：成员名单、贴纸、回复、上传、语音都还没接（见任务 T2）。
- **大厅只支持直连**：自建中继没有房间目录，只能进已订阅的旧房间。
- **「仅 @我」的通知过滤只管 JS 路径**：由原生前台服务弹出的通知（后台/锁屏时收到的那些）
  暂不过滤，每条非自己的消息都会弹。两者同时开着时以原生路径为准。
- 图片/贴纸走 expo-image 的磁盘缓存，但**没有**预下载，弱网下仍是一张张地加载。
- 音频只做卡片，点开交给系统播放器；不做上游那套 WebAudio 波形可视化。
- 没有已读回执（未读数与 @ 角标是本地算的）。

## 跑起来

前提：连自建中继的话，中继需已启动并注册过一台设备（见 `../relay/README.md`）。
直连官方后端则什么都不需要。

```bash
npm install
npx expo start          # 手机 Expo Go 扫码
```

**Expo Go 里能验证**：连接、收发、历史回填、前台通知。
**必须 development build**：常驻通知 / 后台收消息靠原生前台服务，不参与 Expo Go。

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

## 目录

```
App.tsx                    根组件：设置加载、深链、通知点开、三屏状态切换
src/config.ts              设置读写与凭据解析
src/db.ts                  expo-sqlite：messages / outbox / kv
src/store.ts               useSyncExternalStore 的极简状态容器
src/net/client.ts          ClientRouter：直连/中继模式切换
src/net/upstream-ws.ts     直连官方后端的 WS 客户端（访客 cookie / 重连 / 历史）
src/net/rooms/             房间大厅与用户房：types（id/链接解析）/ api / lobby / session
src/net/friends/           好友：/api/social 的类型、状态与管理器
src/net/dm/                私信：/api/dm 管理器、状态、列表视图模型
src/net/relay-ws.ts        中继 WS 客户端（鉴权/订阅/心跳/退避/outbox）
src/net/guest-session.ts   直连模式的访客 cookie 获取与续期
src/net/sekai-pass.ts      SEKAI Pass 登录的 JS 薄壳（凭据由原生层持有）
src/net/inbox.ts           消息落库后的共用副作用：未读、@检测、通知门控
src/net/rest.ts            历史回填与 WireMessage 类型
src/notify/index.ts        JS 侧本地通知（原生服务不在时的兜底）与前台抑制
src/sekai/tokenize.ts      从网页端 sekai-renderer.js 移植的分词器
src/sekai/render.tsx       RN 渲染子集
src/sekai/mention.ts       「这条在 @ 我吗」：Mention token + 纯文本 @
src/ui/MainScreen.tsx      三栏主界面（横向分页 + 底部导航）
src/ui/RoomsPane.tsx       公开频：房间大厅
src/ui/ManagedRoomScreen.tsx  用户房会话（ManagedRoom）
src/ui/DmPane.tsx          私信列表（三过滤器）
src/ui/FriendsPane.tsx     好友面板
src/ui/*.tsx               会话页、设置页、在线成员名单、私信线程等
modules/relay-service/     Kotlin Expo Module：双前台服务 + 原生 WS + SEKAI Pass
test/*.test.ts             25 个测试文件、198 条用例（含与网页端逐 token 的差分对比）
```

## 构建

```bash
./scripts/android.sh          # 同步原生配置 + Metro + 安装 + 启动
./scripts/android.sh build    # 只打 debug APK
```

脚本和 `npm run android` 会先同步 `app.json` 与图标，并保留现有原生构建缓存。
更新图标后需要重新打包、覆盖安装。

需要 JDK 17 + Android SDK + NDK。本机环境细节、构建耗时、ABI 选择，以及
「GitHub 不可达 / Maven 时通时断」这类网络环境下的坑，见 [docs/DEV-NOTES.md](docs/DEV-NOTES.md)。

## 下一步

1. **开机自启**：boot receiver（`RECEIVE_BOOT_COMPLETED`），重启后按持久化参数拉起前台服务；
2. 原生通知路径补上「仅 @我」过滤，与 JS 侧的 `notifyMode` 对齐；
3. 图片/贴纸预下载，弱网不再一张张加载；
4. 用电量优化白名单引导页（告诉用户怎么把 App 从电池优化里放出来）；
5. 用户房对齐公频聊天样式（成员名单/贴纸/回复/上传/语音，任务 T2）；
6. 房间管理：创建房间、改资料、邀请管理。

## 文档

- **[docs/PROTOCOL.md](docs/PROTOCOL.md)** - 直连模式的上游协议流程、token 为什么放在原生层。改 `src/net/` 之前先读。
- **[docs/QUIRKS.md](docs/QUIRKS.md)** - 上游那些「看着像 bug、但确实是设计如此」的行为（比如 AI 人设的回复是以人类自己的身份发出的），以及 Maze 的应对，每条都有源码/实机证据。改渲染或发送逻辑之前先看一眼，能省掉一轮误判。
- **[docs/TESTING.md](docs/TESTING.md)** - 验证命令与实机测试报告（某个时间点的快照，会过期）。
- **[docs/DEV-NOTES.md](docs/DEV-NOTES.md)** - 开发笔记：本机构建环境、网络坑、与计划的偏差。不是用户文档，是写给维护者的杂记。
- **[docs/ROOMS.md](docs/ROOMS.md)** - 两套房间（旧聊天室 / 用户房）的协议差异、大厅接口、加入入口与已知限制。改 `src/net/rooms/` 之前先读。

## 贡献与安全

欢迎贡献！提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
发现安全漏洞请走 [SECURITY.md](SECURITY.md) 里的私密渠道，不要公开披露。

## 许可

AGPL-3.0-only。分词器移植自 AGPL 的 `sekai-renderer.js`，衍生作品必须同协议公开。

**声明**：本项目是非官方、非商业性质的粉丝作品，受 *Project SEKAI COLORFUL STAGE! feat. Hatsune Miku*
启发，与 SEGA、Colorful Palette、Crypton Future Media 及任何其他相关版权持有方无任何官方关联。
游戏相关素材（包括但不限于角色、音乐、图像）的版权归其各自的版权持有方所有。

---

<div align="center">

**[SEKAI 生态](https://sekai.nightcord.de5.net)** 的一部分

Made with 💜 by the [25-ji-code-de](https://github.com/25-ji-code-de) team

</div>
