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
     * 开始登录：起本地回环监听，返回要在系统浏览器里打开的授权地址。
     * 结果通过 onAuth 事件回来（{ok, message, state}）。
     */
    Function("beginLogin") {
      val context = appContext.reactContext ?: return@Function ""
      SekaiPass.attach(context)
      val (verifier, challenge) = SekaiPass.createPkce()
      val expected = SekaiPass.createState()
      val started = LoopbackLogin.start { query ->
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
          return@start
        }
        android.util.Log.i("NightcordPass", "callback accepted, exchanging code (len=${code.length})")
        SekaiPass.exchangeCode(code, verifier) { ok, message ->
          android.util.Log.i("NightcordPass", "exchange done ok=$ok msg=$message")
          sendEvent("onAuth", mapOf("ok" to ok, "message" to message, "state" to SekaiPass.state()))
        }
      }
      if (!started) {
        sendEvent("onAuth", mapOf("ok" to false, "message" to "本地端口 53682 绑不上（可能被占用）"))
        return@Function ""
      }
      SekaiPass.authorizeUrl(expected, challenge)
    }

    Function("cancelLogin") { LoopbackLogin.stop() }

    Function("logout") {
      LoopbackLogin.stop()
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
