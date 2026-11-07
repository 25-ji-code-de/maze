# Maze 的实机测试报告

这里记录的是**某个时间点**的实测结果，环境变了（新手机、新系统、新 Expo）结论可能就不再成立。
发现过期条目请直接更新，不要另起新表。

## 验证命令

```bash
node --test test/*.test.ts     # 分词器：28 个用例，含与网页端逐 token 差分
npx tsc --noEmit               # 类型检查
npx expo export --platform android --output-dir /tmp/nc-export   # 打包验证
```

## 实机测试（SOG06 + Expo Go 58.0.5，USB + adb reverse）

注意：表中「后台收消息（Expo Go）失败」一行是历史记录，佐证的是「为什么必须写原生服务」；
当前正解是 **development build + 原生前台服务**（表中加粗的三行），锁屏/后台收通知已实测通过。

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
| **通知按房间折叠成组** | **通过**：连续消息折叠为一张 group summary 卡片（角标计数，InboxStyle 展开），点进房间后该房间子通知与折叠卡片一并清除（2026-11-07，dev build） |

## 未验证

- 在手机上手动输入并发送（自动化输入被中文输入法的组合态卡住，`TextInput` 拿不到内容）。
- relay 侧的发送路径由 `relay/test/relay.test.mjs` 覆盖（ack + self 回声 + 双设备广播），不算未验证。

## 测通知时的坑

- `relay/scripts/send.mjs` 借的是中继自己的上游身份发消息，relay 给订阅设备标的 `self=true` 是**设计如此**（self 消息不弹通知）。要触发通知，得用一个**独立身份**发——例如以访客身份直连上游（cookie + Origin 头缺一不可，见 PROTOCOL.md）。
