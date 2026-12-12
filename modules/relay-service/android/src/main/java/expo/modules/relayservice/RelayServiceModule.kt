package expo.modules.relayservice

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * JS 侧入口：`modules/relay-service/index.ts`。
 *
 * 连接、心跳、重连、通知全部在 Service 里；这里只做三件事——
 * 启停、把帧转给 JS、把「App 是否在前台/在看哪个房间」告诉 Service，
 * 后者决定要不要弹通知。
 */
class RelayServiceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RelayService")

    Events("onFrame", "onState", "onAuth")

    OnCreate {
      appContext.reactContext?.let { SekaiPass.attach(it) }
      RelayBus.frameListener = { raw, room -> sendEvent("onFrame", mapOf("raw" to raw, "room" to (room ?: ""))) }
      RelayBus.stateListener = { state -> sendEvent("onState", mapOf("state" to state)) }
    }

    OnDestroy {
      RelayBus.frameListener = null
      RelayBus.stateListener = null
    }

    Function("isAvailable") { true }

    // --- SEKAI Pass -----------------------------------------------------

    /** 当前登录态；未登录时 authenticated=false。 */
    Function("authState") { SekaiPass.state() }

    /**
     * 取有效 access token（快过期会先刷新）。凭据仍留在原生层，JS 用完即弃、不落盘。
     * DM REST/WS 需要 Bearer；未登录或刷新失败返回 null。
     */
    AsyncFunction("accessToken") { force: Boolean, promise: expo.modules.kotlin.Promise ->
      SekaiPass.accessToken(force) { token -> promise.resolve(token) }
    }

    /**
     * 开始登录：返回要在系统浏览器里打开的授权地址。
     * 浏览器授权后 IdP 302 到 uk.nightcord.mobile://oauth/callback，
     * 系统按 intent-filter 拉起 App，JS 的 Linking 收到后经 deliverLoginCallback 回到这里。
     * 结果通过 onAuth 事件回来（{ok, message, state}）。
     */
    Function("beginLogin") {
      val context = appContext.reactContext ?: return@Function ""
      SekaiPass.attach(context)
      val (verifier, challenge) = SekaiPass.createPkce()
      val expected = SekaiPass.createState()
      LoginCallbackBridge.arm { query ->
        val code = query["code"]
        val returned = query["state"]
        val error = query["error"]
        if (error != null || code == null || returned != expected) {
          // 只记长度和是否相等，别把授权码写进日志
          android.util.Log.w(
            "NightcordPass",
            "callback rejected: error=$error codeLen=${code?.length ?: 0} stateMatch=${returned == expected}",
          )
          sendEvent(
            "onAuth",
            mapOf(
              "ok" to false,
              "message" to (error ?: if (code == null) "没有拿到授权码" else "state 不匹配，已忽略"),
            ),
          )
          return@arm
        }
        android.util.Log.i("NightcordPass", "callback accepted, exchanging code (len=${code.length})")
        SekaiPass.exchangeCode(code, verifier) { ok, message ->
          android.util.Log.i("NightcordPass", "exchange done ok=$ok msg=$message")
          sendEvent("onAuth", mapOf("ok" to ok, "message" to message, "state" to SekaiPass.state()))
        }
      }
      SekaiPass.authorizeUrl(expected, challenge)
    }

    Function("cancelLogin") { LoginCallbackBridge.disarm() }

    /**
     * JS 深链路由转发：App 的 Linking 收到 uk.nightcord.mobile:// 回调后
     * 把 query 递进来。返回 true 表示被消费。
     */
    Function("deliverLoginCallback") { query: Map<String, String> ->
      LoginCallbackBridge.deliver(query)
    }

    Function("logout") {
      LoginCallbackBridge.disarm()
      SekaiPass.logout {
        sendEvent("onAuth", mapOf("ok" to true, "message" to "已登出", "state" to SekaiPass.state()))
      }
    }

    Function("isRunning") { RelayForegroundService.running }

    // --- 直连官方后端 ---------------------------------------------------

    Function("isUpstreamRunning") { UpstreamForegroundService.running }

    Function("startUpstream") { origin: String, roomsJson: String, name: String ->
      val context = appContext.reactContext ?: return@Function false
      UpstreamForegroundService.start(context, origin, roomsJson, name)
      true
    }

    Function("stopUpstream") {
      appContext.reactContext?.let { UpstreamForegroundService.shutdown(it) }
    }

    /** 直连模式的发送：目标房间由 JS 指定（一个房间一条连接）。 */
    Function("sendUpstream") { room: String, text: String ->
      UpstreamForegroundService.sendMessage(room, text)
    }

    /** 语音信令帧原样上 socket（voice:ticket 等，不包 message 壳）；未 ready 返回 false。 */
    Function("sendUpstreamControl") { room: String, frameJson: String ->
      UpstreamForegroundService.sendControl(room, frameJson)
    }

    /** 某个房间的在线名单（JSON 数组字符串）。原生一直收帧，这份比 JS 侧准。 */
    Function("roomMembers") { room: String -> UpstreamForegroundService.roomMembers(room) }

    /** 原生没起来时，JS 可以用它拿访客凭据（同一条身份，不会变成两个访客）。 */
    Function("guestCookie") { UpstreamForegroundService.guestCookie() }

    Function("start") { url: String, auth: String, sinceJson: String, identity: String ->
      val context = appContext.reactContext ?: return@Function false
      RelayForegroundService.start(context, url, auth, sinceJson, identity)
      true
    }

    Function("stop") {
      appContext.reactContext?.let { RelayForegroundService.shutdown(it) }
    }

    Function("send") { frame: String ->
      RelayForegroundService.sendFrame(frame)
    }

    /** App 在前台时把当前房间报上来，正在看的房间就不弹通知。 */
    Function("updateViewing") { active: Boolean, room: String? ->
      RelayForegroundService.appActive = active
      RelayForegroundService.viewingRoom = room
      UpstreamForegroundService.appActive = active
      UpstreamForegroundService.viewingRoom = room
      // 进了房间就清掉该房间积下的通知（子通知 + 折叠卡片），不然看完回来通知栏还挂着。
      if (active && room != null) {
        appContext.reactContext?.let { MessageNotifier.clear(it, room) }
      }
    }
  }
}
