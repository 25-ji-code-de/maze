# Nightcord 的两套房间与 Maze 的接法

Maze（`mobile/`）现在同时支持两种「房间」，它们**协议不兼容**，看代码时不要混：

| | 旧聊天室 | 用户房（ManagedRoom） |
|---|---|---|
| id | 官方频道 `[a-z0-9-]{1,32}`（如 `nightcord-default`）、旧私密房 64 位 hex | `r_` + 32 hex |
| 地址 | `/api/room/<id>/websocket` | `/api/rooms/<id>/websocket` |
| 鉴权 | 昵称或访客 cookie | WS 首帧 `auth` + SEKAI Pass token，5 分钟租约、到期前 60s 续 |
| 首帧 | 服务端重放最近 100 条 | `ready`：房间元数据 + 历史页 + 成员页 + 在线名单 |
| 历史 | 固定 100 条重放 | `history` 帧分页（before/after，单页 ≤50） |
| 后台 | 原生前台服务（锁屏/退后台能收+通知） | 纯 JS WebSocket（App 活着才连） |
| 目录 | 不在大厅里 | 大厅（config / 公开列表 / 我的房间） |

## 大厅（公开频）

- `GET /api/rooms/config`：`{mode, create, discovery, official[]}`，匿名可读
- `GET /api/rooms?cursor=`：公开房间，20/页，keyset cursor，**只有 id/name/description/listed_at**（没有成员数/在线数）
- `GET /api/me/rooms`：我加入过的用户房，只有 id + 加入时的名字
- `GET /api/rooms/:id` → `{room, role}`；`POST /join`、`POST /leave`
- 邀请：`POST /invites/preview`（带 64hex secret）→ `POST /invites/accept`；链接格式
  `https://<web>/?room=r_<32hex>#invite=<64hex>`（secret 只在生成时返回一次）

`src/net/rooms/` 的分工：

- `types.ts`：线上类型、`parseRoomTarget()`（id/链接/邀请）、错误码文案
- `api.ts`：REST 封装（只有 config 与公开列表走匿名）
- `lobby.ts`：大厅状态（官方/公开/我的/加入）
- `session.ts`：ManagedRoom 会话（auth 租约、ready、历史、收发、在线人数、显示规则、重连）

## 加入房间的入口

1. 大厅点击公开房间 → 已在房内直接进；否则「确认加入」→ `join`
2. 页头「＋」→ 可粘贴频道名、`r_` 房间 id、64 位私密房 id、带 `#invite=` 的邀请链接
3. 深链 `nightcordapp://room/<id>` → 按 id 前缀分流：`r_` 走用户房，其余走旧聊天室

## 已知限制

- **用户房没有后台通知**：只有 JS WebSocket，退到后台就断。要做需要把原生前台服务扩到新协议。
- 用户房页面是独立的最小实现（`src/ui/ManagedRoomScreen.tsx`）：文本、历史、显示规则、离开房间。
  成员名单/贴纸/回复/上传/语音尚未接入（任务 T2：对齐公频聊天样式）。
- 大厅元数据很薄：列表没有成员数和在线数，只有进房后才看得到。
- `myRooms` 只有 id 和加入时的名字，卡片上显示的就是这两个字段。
- 旧频道没有元数据接口，显示名沿用上游前端硬编码：`nightcord-default → 作业`、`nightcord-test → 测试`
  （`nightcord/js/ui/room-view.js:11`）。

上游权威实现：`nightcord/backend/src/rooms/*`、`nightcord/js/services/rooms.js`、
`nightcord/js/network/managed-room-session.js`。
