# Maze 的上游协议笔记

记录 Nightcord 上游协议的样子、变动历史，以及 Maze 客户端在协议层做的关键决策。
改 `src/net/` 或鉴权相关代码之前建议先读这个；上游行为里「看着像 bug」的部分在
[QUIRKS.md](QUIRKS.md)，两者互补。

## 直连模式的协议流程

2026-11 Nightcord 把后端从 Cloudflare 公共 demo 换成了自己的
`chat.nightcord.de5.net`，并要求先换访客 cookie 才能收帧。

直连模式把这件事做到了手机端，实现见 `src/net/upstream-ws.ts` / `guest-session.ts`，
协议以仓库里 `../nightcord/backend/src/chat.ts` 为准：

- 先 `POST /api/guest/session` 拿 `__Host-nightcord_guest`；
- 握手头带 `origin` + 这条 cookie（缺 cookie 时握手会成功但**永远零帧**，最难排查）；
- 首帧 `{name}`（或认证态 `{accessToken}`），**带 `isMobile: true`**——OkHttp/RN
  的 User-Agent 是通用串，服务端探不出设备形态（上游 `fa9295fe` 起的要求）；
- 服务端先重放历史、再发 `{ready}`；profile 从此带 `isMobile` 设备提示（presence
  按身份聚合：任一连接是移动端即为 true；历史消息回填 false）；
- 消息帧带完整 `user` profile，所以 self 判定用 `user.id`；
- 没有 ack、没有 seq：重连重放会把自己的消息带回来，不需要「未确认」状态。

连中继时这些全部由 Shadow 处理，手机只连 `ws://…/v1/ws`。

注意：直连协议在 Kotlin 层还有一份并行实现（`modules/relay-service/` 的
`UpstreamForegroundService.kt`：访客 cookie、在线名单、断线自愈都在原生侧维护）。
改协议或上游口径时，JS（`src/net/upstream-ws.ts`）与原生两份要同步。

## 为什么 token 放在原生层

上游的 auth lease 只有 **5 分钟**（`backend/src/identity.ts` 的 `AUTH_LEASE_MS`），到点必须
换 token；而 refresh token **每次刷新都轮换**，旧的立刻失效。这两条加起来意味着凭据只能有
一个持有者，而且必须在 JS 被挂起时也能刷新——所以 `SekaiPass.kt` 独占凭据，
JS 只是「打开浏览器、等结果」的薄壳。凭据落在应用私有目录，不进日志、不回显全文。
