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
      RelayBus.frameListener = { raw -> sendEvent("onFrame", mapOf("raw" to raw)) }
      RelayBus.stateListener = { state -> sendEvent("onState", mapOf("state" to state)) }
    }

    OnDestroy {
      RelayBus.frameListener = null
      RelayBus.stateListener = null
    }

    Function("isAvailable") { true }

    Function("isRunning") { RelayForegroundService.running }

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
    }
  }
}
