package expo.modules.relayservice

/**
 * 服务与 JS 之间的唯一通道。
 *
 * 服务是进程级单例，而 Expo Module 的生命周期跟 JS 运行时走；用一个极简
 * 总线解耦，避免服务持有 Module 引用（会泄漏 Activity/Context）。
 */
object RelayBus {
  /** 收到上游帧时回调（原样 JSON 字符串）。App 不在前台时可以没人消费。 */
  @Volatile
  var frameListener: ((String) -> Unit)? = null

  /** 连接状态变化：up / down。 */
  @Volatile
  var stateListener: ((String) -> Unit)? = null

  fun emitFrame(raw: String) {
    frameListener?.invoke(raw)
  }

  fun emitState(state: String) {
    stateListener?.invoke(state)
  }
}
