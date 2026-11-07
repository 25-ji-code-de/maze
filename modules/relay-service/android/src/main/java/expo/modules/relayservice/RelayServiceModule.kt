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

    Events("onFrame", "onState")

    OnCreate {
      RelayBus.frameListener = { raw, room -> sendEvent("onFrame", mapOf("raw" to raw, "room" to (room ?: ""))) }
      RelayBus.stateListener = { state -> sendEvent("onState", mapOf("state" to state)) }
    }

    OnDestroy {
      RelayBus.frameListener = null
      RelayBus.stateListener = null
    }

    Function("isAvailable") { true }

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
    }
  }
}
