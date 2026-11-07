package expo.modules.relayservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * 直连官方后端的常驻连接。
 *
 * 为什么另起一个服务而不是往 RelayForegroundService 里塞分支：那是条已经在跑、
 * 已经被真机验证过的路径，两套协议挤在一个类里，出问题时分不清是谁挂的。
 *
 * 协议照 nightcord/backend/src/chat.ts：
 *   POST /api/guest/session 拿 __Host-nightcord_guest
 *   → 一房间一条 WS，握手带 origin + cookie
 *   → 首帧 {name}
 *   → 服务端先重放最多 100 条历史，再发 {ready}
 *   → 消息帧 {name, message, timestamp, user}
 * 保活只能用 WS 协议层 ping（OkHttp 的 pingInterval），应用层发帧会被当成聊天正文。
 */
class UpstreamForegroundService : Service() {

  companion object {
    private const val TAG = "NightcordUpstream"
    private const val STATUS_CHANNEL = "relay_status"
    private const val MESSAGES_CHANNEL = "relay_messages"
    private const val STATUS_NOTIFICATION_ID = 1002
    private const val WEB_ORIGIN = "https://nightcord.de5.net"
    private const val COOKIE_NAME = "__Host-nightcord_guest"
    /** 上游正文上限，超过会被服务端直接拒收。 */
    private const val MAX_BODY = 256

    @Volatile var appActive: Boolean = false
    @Volatile var viewingRoom: String? = null

    @Volatile var running: Boolean = false
      private set

    @Volatile private var instance: UpstreamForegroundService? = null

    /** JS 侧需要访客 cookie 时（原生服务没起来）由它兜底。 */
    @Volatile private var lastCookie: String = ""

    fun start(context: Context, origin: String, roomsJson: String, name: String) {
      val intent = Intent(context, UpstreamForegroundService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_ORIGIN, origin)
        putExtra(EXTRA_ROOMS, roomsJson)
        putExtra(EXTRA_NAME, name)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
    }

    fun shutdown(context: Context) {
      context.startService(Intent(context, UpstreamForegroundService::class.java).apply {
        action = ACTION_STOP
      })
    }

    fun sendMessage(room: String, text: String): Boolean = instance?.sendTo(room, text) ?: false

    fun guestCookie(): String = instance?.cookie ?: lastCookie

    const val ACTION_START = "expo.modules.relayservice.UPSTREAM_START"
    const val ACTION_STOP = "expo.modules.relayservice.UPSTREAM_STOP"
    private const val EXTRA_ORIGIN = "origin"
    private const val EXTRA_ROOMS = "rooms"
    private const val EXTRA_NAME = "name"
  }

  /** 一个房间一条连接。 */
  private inner class RoomLink(val room: String) {
    var gen = 0
    var socket: WebSocket? = null
    var ready = false
    var attempt = 0
    var lastFrameAt = 0L
    var guestRecoveries = 0
    var dead = false
    /** 这条连接是否曾经 ready 过：首次的 session 帧在 ready 之前（历史回放），不能算数。 */
    var everReady = false
    val queued = ArrayDeque<String>()
  }

  private val handler = Handler(Looper.getMainLooper())
  private val links = LinkedHashMap<String, RoomLink>()
  private var client: OkHttpClient? = null
  private var origin: String = ""
  private var httpOrigin: String = ""
  private var name: String = ""
  private var stopped = true

  @Volatile private var cookie: String = ""
  private var cookieExpiresAt = 0L
  /** 自己的 profile.id（guest:<uuid>），用来判定哪条消息是自己发的。 */
  private var selfId: String? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        stopSelf()
        return START_NOT_STICKY
      }
      ACTION_START -> {
        origin = intent.getStringExtra(EXTRA_ORIGIN) ?: return START_NOT_STICKY
        httpOrigin = origin.replaceFirst("ws", "http").trimEnd('/')
        name = intent.getStringExtra(EXTRA_NAME) ?: ""
        val rooms = parseRooms(intent.getStringExtra(EXTRA_ROOMS))
        if (rooms.isEmpty()) return START_NOT_STICKY
        startForegroundCompat()
        stopped = false
        running = true
        // 可能是换了身份（登录/登出）或改了房间：旧 socket 必须拆掉重连，
        // 否则会继续以原来的身份说话
        resetLinks()
        openAll(rooms)
        return START_STICKY
      }
      else -> {
        // 被系统重启时没有参数：已经连过的房间记录还在，但 origin 丢了就别硬连
        if (origin.isEmpty() || links.isEmpty()) {
          stopSelf()
          return START_NOT_STICKY
        }
        startForegroundCompat()
        stopped = false
        running = true
        openAll(links.keys.toList())
        return START_STICKY
      }
    }
  }

  override fun onDestroy() {
    instance = null
    stopped = true
    running = false
    lastCookie = cookie
    handler.removeCallbacksAndMessages(null)
    links.values.forEach { link ->
      link.gen += 1
      link.socket?.close(1000, "service stopped")
      link.socket = null
      link.ready = false
    }
    links.clear()
    client?.dispatcher?.executorService?.shutdown()
    client = null
    RelayBus.emitState("down")
    super.onDestroy()
  }

  // --- 连接 ---------------------------------------------------------------

  private fun okHttp(): OkHttpClient {
    client?.let { return it }
    val built = OkHttpClient.Builder()
      // 上游不发应用层心跳，只能靠协议层 ping 保活；OkHttp 会自动回 pong
      .pingInterval(25, TimeUnit.SECONDS)
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .build()
    client = built
    return built
  }

  /** 拆掉现有连接（换身份/换房间时用）。 */
  private fun resetLinks() {
    links.values.forEach { link ->
      link.gen += 1
      link.ready = false
      link.everReady = false
      link.dead = false
      link.attempt = 0
      link.guestRecoveries = 0
      link.queued.clear()
      link.socket?.close(1000, "identity changed")
      link.socket = null
    }
    links.clear()
  }

  private fun openAll(rooms: List<String>) {
    ensureGuestSession { ok ->
      if (!ok || stopped) return@ensureGuestSession
      for (room in rooms) {
        val link = links.getOrPut(room) { RoomLink(room) }
        if (link.socket != null || link.dead) continue
        link.gen += 1
        connect(link, link.gen)
      }
    }
  }

  /** 拿访客会话；已经有未过期的就复用。 */
  private fun ensureGuestSession(force: Boolean = false, onDone: (Boolean) -> Unit) {
    if (!force && cookie.isNotEmpty() && cookieExpiresAt > System.currentTimeMillis()) {
      onDone(true)
      return
    }
    val builder = Request.Builder()
      .url("$httpOrigin/api/guest/session")
      .post(ByteArray(0).toRequestBody())
      .header("origin", WEB_ORIGIN)
    if (cookie.isNotEmpty()) builder.header("cookie", cookie)
    okHttp().newCall(builder.build()).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        Log.w(TAG, "guest session failed: ${e.message}")
        handler.post { onDone(false) }
      }

      override fun onResponse(call: Call, response: Response) {
        response.use { res ->
          val body = res.body?.string().orEmpty()
          val matched = res.headers.values("Set-Cookie")
            .firstOrNull { it.startsWith("$COOKIE_NAME=") }
            ?.substringBefore(';')
          if (!res.isSuccessful) {
            Log.w(TAG, "guest session HTTP ${res.code} $body")
          }
          if (!matched.isNullOrEmpty()) cookie = matched
          val expiresAt = try {
            JSONObject(body).optLong("expiresAt", 0L)
          } catch (e: Exception) {
            0L
          }
          if (expiresAt > 0) cookieExpiresAt = expiresAt
          handler.post { onDone(cookie.isNotEmpty()) }
        }
      }
    })
  }

  private fun connect(link: RoomLink, myGen: Int) {
    if (stopped || link.dead) return
    // 登录过就用正式身份；换不到 token 绝不偷偷降级成访客——那会以别人的名字说话
    if (SekaiPass.authenticated) {
      SekaiPass.accessToken(false) { token ->
        if (token == null) {
          Log.w(TAG, "拿不到 SEKAI Pass token，本房间暂不连接")
          return@accessToken
        }
        if (stopped || myGen != link.gen) return@accessToken
        openSocket(link, myGen, token, null)
      }
      return
    }
    ensureGuestSession { ok ->
      if (!ok || stopped || myGen != link.gen) return@ensureGuestSession
      openSocket(link, myGen, null, cookie)
    }
  }

  private fun openSocket(link: RoomLink, myGen: Int, token: String?, cookie: String?) {
    val url = "$origin/api/room/${Uri.encode(link.room)}/websocket"
    val builder = Request.Builder().url(url).header("origin", WEB_ORIGIN)
    if (cookie != null) builder.header("cookie", cookie)
    val request = builder.build()

    link.lastFrameAt = System.currentTimeMillis()
    val socket = okHttp().newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (myGen != link.gen) {
          webSocket.cancel()
          return
        }
        link.attempt = 0
        // 认证态首帧带 token；访客态才发名字
        val hello = if (token != null) {
          JSONObject().put("accessToken", token)
        } else {
          JSONObject().put("name", name)
        }
        webSocket.send(hello.toString())
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (myGen != link.gen) return
        link.lastFrameAt = System.currentTimeMillis()
        handleFrame(link, text)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (myGen != link.gen) return
        Log.w(TAG, "[${link.room}] socket failure: ${t.message}")
        link.socket = null
        link.ready = false
        RelayBus.emitState("down")
        scheduleReconnect(link, myGen)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (myGen != link.gen) return
        link.socket = null
        link.ready = false
        RelayBus.emitState("down")
        scheduleReconnect(link, myGen)
      }
    })
    link.socket = socket
  }

  private fun scheduleReconnect(link: RoomLink, myGen: Int) {
    if (stopped || link.dead || myGen != link.gen) return
    val delay = minOf(30_000L, 1_000L * (1 shl minOf(link.attempt, 5)))
    link.attempt += 1
    handler.postDelayed({
      if (!stopped && myGen == link.gen && !link.dead) connect(link, link.gen)
    }, delay)
  }

  // --- 帧 -----------------------------------------------------------------

  private fun handleFrame(link: RoomLink, text: String) {
    val frame = try {
      JSONObject(text)
    } catch (e: Exception) {
      return
    }
    RelayBus.emitFrame(text, link.room)

    val code = frame.optString("code", "")
    if (code.isNotEmpty()) {
      handleCode(link, code)
      return
    }

    val user = frame.optJSONObject("user")

    // 只有会话帧里的 profile 才是「我」。消息帧带的是发送者的 profile，
    // 用它覆盖 selfId 会把别人的消息当成自己发的——既误判 self，也会吞掉通知。
    if (frame.optString("type") == "session") {
      user?.optString("id", "")?.takeIf { it.isNotEmpty() }?.let { selfId = it }
      frame.optLong("guestExpiresAt", 0L).takeIf { it > 0 }?.let { cookieExpiresAt = it }
      // 同一条 socket 上换 token 成功后，服务端回的是新的 session 帧而不是 ready。
      // 之前 ready 过就说明这次是换证完成：恢复可用状态并把排队中的正文补发出去。
      if (link.everReady && !link.ready) {
        link.ready = true
        RelayBus.emitState("up")
        flushQueue(link)
      }
      return
    }

    if (frame.optBoolean("ready", false)) {
      user?.optString("id", "")?.takeIf { it.isNotEmpty() }?.let { selfId = it }
      link.ready = true
      link.everReady = true
      link.guestRecoveries = 0
      RelayBus.emitState("up")
      flushQueue(link)
      return
    }

    if (frame.has("joined") || frame.has("quit") || frame.optString("type") == "profile") return

    if (frame.has("message") && frame.has("timestamp")) {
      maybeNotify(link, frame)
    }
  }

  private fun handleCode(link: RoomLink, code: String) {
    when (code) {
      "guest_session_required" -> {
        link.ready = false
        if (link.guestRecoveries >= 1) {
          link.dead = true
          Log.w(TAG, "[${link.room}] 访客身份保不住，停止重连")
          return
        }
        link.guestRecoveries += 1
        cookie = ""
        cookieExpiresAt = 0
        ensureGuestSession(force = true) { ok ->
          if (!ok || stopped) return@ensureGuestSession
          link.gen += 1
          link.socket?.cancel()
          link.socket = null
          connect(link, link.gen)
        }
      }
      "auth_invalid" -> {
        link.dead = true
        link.ready = false
        Log.w(TAG, "[${link.room}] 登录失效，停止重连，需要重新登录")
      }
      "auth_required" -> {
        // auth lease 只有 5 分钟：在同一条 socket 上换 token，不用重连
        link.ready = false
        if (!SekaiPass.authenticated) return
        SekaiPass.accessToken(force = true) { token ->
          if (token == null) {
            Log.w(TAG, "[${link.room}] token 刷新失败")
            return@accessToken
          }
          val frame = JSONObject().put("type", "auth").put("accessToken", token).toString()
          links.values.forEach { each -> each.socket?.send(frame) }
        }
      }
      "auth_unavailable", "guest_unavailable", "rate_limited" -> {
        link.ready = false
        Log.w(TAG, "[${link.room}] 服务端 code=$code")
      }
      else -> Log.w(TAG, "[${link.room}] 服务端 code=$code")
    }
  }

  /**
   * 只有不是自己发的、且不是正在看的房间才弹通知。
   *
   * ready 之前到的都是服务端重放的历史（最多 100 条）——不拦的话，第一次连上
   * 这个房间会一次弹一百条通知，而 JS 侧的 backlog 判断对原生层不起作用。
   */
  private fun maybeNotify(link: RoomLink, frame: JSONObject) {
    if (!link.ready) return
    val user = frame.optJSONObject("user")
    val userId = user?.optString("id", "") ?: ""
    if (selfId != null && userId == selfId) return
    if (appActive && viewingRoom == link.room) return
    val sender = user?.optString("displayName", "")?.takeIf { it.isNotEmpty() }
      ?: frame.optString("name", "")
    notifyMessage(link.room, frame.optLong("timestamp", 0L), sender, frame.optString("message", ""))
  }

  // --- 发送 ---------------------------------------------------------------

  private fun sendTo(room: String, text: String): Boolean {
    val body = text.trim()
    if (body.isEmpty() || body.length > MAX_BODY) return false
    val link = links[room] ?: return false
    if (!link.ready || link.socket == null) {
      if (link.queued.size < 20) link.queued.addLast(body)
      return true
    }
    return rawSend(link, body)
  }

  private fun rawSend(link: RoomLink, body: String): Boolean {
    val socket = link.socket ?: return false
    return try {
      socket.send(JSONObject().apply { put("message", body) }.toString())
    } catch (e: Exception) {
      false
    }
  }

  /** ready 之前攒下的正文，按序补发（上游在 ready 之前会丢消息）。 */
  private fun flushQueue(link: RoomLink) {
    while (link.queued.isNotEmpty()) {
      if (!rawSend(link, link.queued.first())) return
      link.queued.removeFirst()
    }
  }

  // --- 通知 ---------------------------------------------------------------

  private fun startForegroundCompat() {
    ensureChannels()
    val notification = NotificationCompat.Builder(this, STATUS_CHANNEL)
      .setContentTitle("Nightcord")
      .setContentText("正在接收消息（直连）")
      .setSmallIcon(smallIcon())
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setSilent(true)
      .build()

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(
        STATUS_NOTIFICATION_ID,
        notification,
        android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
      )
    } else {
      startForeground(STATUS_NOTIFICATION_ID, notification)
    }
  }

  private fun smallIcon(): Int =
    resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: android.R.drawable.stat_notify_chat

  private fun ensureChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java) ?: return
    if (manager.getNotificationChannel(STATUS_CHANNEL) == null) {
      manager.createNotificationChannel(
        NotificationChannel(STATUS_CHANNEL, "连接状态", NotificationManager.IMPORTANCE_LOW).apply {
          setShowBadge(false)
        },
      )
    }
    if (manager.getNotificationChannel(MESSAGES_CHANNEL) == null) {
      manager.createNotificationChannel(
        NotificationChannel(MESSAGES_CHANNEL, "消息", NotificationManager.IMPORTANCE_HIGH),
      )
    }
  }

  private fun notifyMessage(room: String, stamp: Long, sender: String, body: String) {
    ensureChannels()
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nightcordapp://room/$room?ts=$stamp")).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val notificationId = (room.hashCode() * 31 + stamp.hashCode()).toInt()
    val pending = PendingIntent.getActivity(
      this,
      notificationId,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val notification: Notification = NotificationCompat.Builder(this, MESSAGES_CHANNEL)
      .setContentTitle(sender.ifEmpty { "Nightcord" })
      .setContentText(preview(body))
      .setStyle(NotificationCompat.BigTextStyle().bigText(preview(body, 300)))
      .setSmallIcon(smallIcon())
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setContentIntent(pending)
      .setGroup("room:$room")
      .build()

    try {
      getSystemService(NotificationManager::class.java)?.notify(notificationId, notification)
    } catch (e: SecurityException) {
      Log.w(TAG, "no permission to notify: ${e.message}")
    }
  }

  private fun parseRooms(raw: String?): List<String> {
    if (raw.isNullOrEmpty()) return emptyList()
    return try {
      val array = JSONArray(raw)
      (0 until array.length()).mapNotNull { index ->
        array.optString(index, "").takeIf { it.isNotEmpty() }
      }
    } catch (e: Exception) {
      emptyList()
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // 用户从最近任务里划掉时，别顺手把常驻连接也带走
    super.onTaskRemoved(rootIntent)
  }
}
