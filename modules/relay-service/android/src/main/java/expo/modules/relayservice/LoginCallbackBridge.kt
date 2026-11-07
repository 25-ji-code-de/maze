package expo.modules.relayservice

/**
 * 包名深链回调的桥。
 *
 * IdP 把授权码 302 到 uk.nightcord.mobile://oauth/callback 后，系统按 intent-filter
 * 拉起 App，RN 的 Linking 把 URL 交给 JS，App.tsx 再调用 deliverLoginCallback 递到这里。
 * 走 JS 路由而不是 MainActivity 补丁：android/ 是 prebuild 产物，补丁会被重新生成抹掉。
 *
 * beginLogin 时 arm、cancelLogin 或送达时 disarm；单次有效，重复/迟到的回调直接丢弃。
 */
object LoginCallbackBridge {
  @Volatile
  private var handler: ((Map<String, String>) -> Unit)? = null

  @Synchronized
  fun arm(handler: (Map<String, String>) -> Unit) {
    this.handler = handler
  }

  @Synchronized
  fun disarm() {
    handler = null
  }

  /** @return true=被登录流程消费；false=没人等回调（比如深链点了但App没在开登录） */
  @Synchronized
  fun deliver(query: Map<String, String>): Boolean {
    val current = handler ?: return false
    handler = null
    current(query)
    return true
  }
}
