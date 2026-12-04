package expo.modules.relayservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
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
    /** 兜底扫描间隔 */
    private const val SWEEP_MS = 30_000L
    /**
     * 静默看门狗：这么久没收到任何帧就当作连接已死，主动拆掉重连。
     * Wi-Fi 连着但 WAN 断时 OkHttp 的 ping 不会报错（写进内核缓冲就算成功），
     * 协议层探测不到这种僵尸连接，只能靠应用层静默兜底。与 JS 侧 SILENCE_LIMIT_MS 同值。
     */
    private const val WATCHDOG_MS = 25_000L
    private const val SILENCE_LIMIT_MS = 75_000L
    /** 上游 SEKAI Pass auth lease 时长（backend/src/identity.ts AUTH_LEASE_MS）。 */
    private const val AUTH_LEASE_MS = 5 * 60_000L
    /** lease 续期巡检间隔。 */
    private const val LEASE_RENEW_MS = 60_000L
    /** lease 剩余不足这么多就提前换证，别卡着点到。 */
    private const val LEASE_RENEW_MARGIN_MS = 120_000L
    /** 探测帧发出后等这么久没回音才认定连接死了。 */
    private const val PROBE_TIMEOUT_MS = 15_000L

    @Volatile var appActive: Boolean = false
    @Volatile var viewingRoom: String? = null

    @Volatile var running: Boolean = false
      private set

    @Volatile private var instance: UpstreamForegroundService? = null

    /** JS 侧需要访客 cookie 时（原生服务没起来）由它兜底。 */
    @Volatile private var lastCookie: String = ""

    private const val PREFS = "upstream_service"

    /**
     * 记住最后一次启动参数。系统把进程杀掉之后会用 START_STICKY 重新拉起服务，
     * 那一次 intent 是 null —— 没有这份记录就再也连不回去了。
     */
    private fun remember(context: Context, origin: String, roomsJson: String, name: String) {
      context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        .putString("origin", origin)
        .putString("rooms", roomsJson)
        .putString("name", name)
        .apply()
    }

    private fun recall(context: Context): Triple<String, String, String>? {
      val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val origin = prefs.getString("origin", "").orEmpty()
      if (origin.isEmpty()) return null
      return Triple(origin, prefs.getString("rooms", "[]").orEmpty(), prefs.getString("name", "").orEmpty())
    }

    fun start(context: Context, origin: String, roomsJson: String, name: String) {
      remember(context, origin, roomsJson, name)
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

  /**
   * 语音信令等控制帧原样上 socket（不包 message 壳）。
   * 不排队：没 ready 就拒，调用方（VoiceManager）有自己的超时与重试节奏。
   */
  fun sendControl(room: String, frameJson: String): Boolean = instance?.sendControlTo(room, frameJson) ?: false

    fun guestCookie(): String = instance?.cookie ?: lastCookie

    /**
     * 某个房间的在线名单（JSON 数组）。
     *
     * 为什么原生也要维护一份：服务端不发完整名单，只在连接建立时把在场成员逐个推一遍，
     * 此后只有 joined/quit 增量。App 在后台被挂起时 JS 收不到这些帧，回到前台名单就过时了；
     * 而原生服务一直活着、一直收帧，所以这份才是准的。
     */
    fun roomMembers(room: String): String {
      val roster = instance?.rosters?.get(room) ?: return "[]"
      val array = JSONArray()
      for (profile in roster.values) array.put(profile)
      return array.toString()
    }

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
    /**
     * 服务端给的 SEKAI Pass lease 到期时刻（ready/session 帧的 authExpiresAt）。
     * auth lease 只有 5 分钟（backend identity.ts AUTH_LEASE_MS），到期不续就什么都干不了
     * （语音 ticket 拒签、membership 作废），leaseRenewer 周期性在同一条 socket 上换证。
     * 0 = 非 token 会话（访客），不需要续。
     */
    var authExpiresAt = 0L
    /** 静默探测的发出时刻；0 = 没有待决探测。收到任何帧即清零。 */
    var probeSentAt = 0L
    /** 正在建连（socket 还没拿到），防止兜底线程重复连 */
    var connecting = false
    val queued = ArrayDeque<String>()
  }

  private val handler = Handler(Looper.getMainLooper())
  private val links = LinkedHashMap<String, RoomLink>()
  /** room -> (userId -> profile JSON)。顺序即加入顺序，与上游 roster 一致。 */
  private val rosters = LinkedHashMap<String, LinkedHashMap<String, JSONObject>>()
  private var client: OkHttpClient? = null
  private var origin: String = ""
  private var httpOrigin: String = ""
  private var name: String = ""
  private var stopped = true

  /**
   * 服务端限流冷却闸（上游 caae885）：错误帧带 retryAfter/reconnectAfter、
   * 429 带 Retry-After。冷却可达分钟级，远超本服务30s 退避上限——不并进来
   * 会被反复关 1013（连接风暴撞 WS 升级 20/min 限流）。
   * 重连调度、发送队列、静默探测都让路于它。
   */
  @Volatile private var retryNotBeforeMs = 0L

  private fun deferReconnect(seconds: Long) {
    if (seconds > 0) {
      retryNotBeforeMs = maxOf(retryNotBeforeMs, System.currentTimeMillis() + minOf(seconds, 3600L) * 1000)
      Log.i(TAG, "限流冷却 ${seconds}s，重连/发送推迟到 ${java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date(retryNotBeforeMs))}")
      // 冷却到期主动补发队列：期间入队的消息没有 ready/session 帧来触发 flush
      handler.postDelayed({
        for (link in links.values) if (link.ready) flushQueue(link)
      }, seconds * 1000 + 50)
    }
  }

  @Volatile private var cookie: String = ""
  private var cookieExpiresAt = 0L
  /** 自己的 profile.id（guest:<uuid>），用来判定哪条消息是自己发的。 */
  private var selfId: String? = null

  /**
   * 兜底：每 30 秒扫一遍，凡是「没有 socket、也没被判死」的房间就再连一次。
   * 网络切换、进程被回收、token 刷新失败这些情况最终都会落回这里，
   * 不用给每条失败路径单独写重试。
   */
  private val sweep = object : Runnable {
    override fun run() {
      if (stopped) return
      for (link in links.values) {
        if (link.socket == null && !link.connecting && !link.dead) {
          link.gen += 1
          connect(link, link.gen)
        }
      }
      handler.postDelayed(this, SWEEP_MS)
    }
  }

  /**
   * 静默看门狗：socket 还在但太久没收到帧（WAN 断、路由黑洞），协议层 ping 探测不到，
   * 必须应用层主动拆。必须用 cancel() 而不是 close()：close 是礼貌挥手，等对端回 close 帧，
   * 黑洞连接上等不到，onClosed/onFailure 永远不会来，socket 引用卡住不清，
   * 兜底线程和 scheduleReconnect 都跳过它——真机上曾因此离线 20 分钟（2026-11-09）。
   * cancel() 立刻触发 onFailure（清 socket、scheduleReconnect），不动 gen——
   * 回调要凭原 gen 认出这是自己那条连接。
   *
   * 但上游服务端在安静房间里**从不主动推帧**（无心跳；backend 与上游 web 均如此），
   * 静默 75 秒是常态而非死连接。直接拆会陷入 ~100 秒一轮的重连循环
   * （2026-11-13 真机实锤：状态栏反复上下线，还连带打断语音的配额续约）。
   * 所以先发探测帧（能换来回音就还活着），超时无回音才认定僵尸、cancel()。
   */
  private val silenceWatchdog = object : Runnable {
    override fun run() {
      if (stopped) return
      val now = System.currentTimeMillis()
      for (link in links.values) {
        val socket = link.socket ?: continue
        if (link.connecting) continue
        val silence = now - link.lastFrameAt
        if (silence <= SILENCE_LIMIT_MS) continue
        // 冷却期不发探测——「冷却中发帧」是服务端直接关连接的红线
        if (link.probeSentAt == 0L && System.currentTimeMillis() >= retryNotBeforeMs) {
          Log.i(TAG, "[${link.room}] 静默 ${silence}ms，发探测帧")
          link.probeSentAt = now
          sendProbe(link)
        } else if (link.probeSentAt != 0L && now - link.probeSentAt > PROBE_TIMEOUT_MS) {
          Log.w(TAG, "[${link.room}] 探测 ${now - link.probeSentAt}ms 无回音，看门狗拆连接")
          socket.cancel()
        }
      }
      handler.postDelayed(this, WATCHDOG_MS)
    }
  }

  /**
   * 探测帧 = 能换来自带回音的最便宜的一帧，顺带各取所需：
   * token 会话发 {type:'auth'}——服务端回 session 帧，且顺手把 5 分钟 lease 续了；
   * 访客发 voice:ticket——服务端回 login_required/ticket 帧（在设 voiceUsed 之前就返回，
   * 无副作用）。服务端对这两类帧的回音都会走 onMessage → lastFrameAt/probeSentAt 复位。
   */
  private fun sendProbe(link: RoomLink) {
    if (SekaiPass.authenticated) {
      SekaiPass.accessToken(false) { token ->
        handler.post {
          if (stopped || link.socket == null || link.probeSentAt == 0L) return@post
          if (token == null) {
            // 换不到 token：关掉走重连，重连路径会 force 刷新
            link.socket?.cancel()
            return@post
          }
          try {
            link.socket?.send(JSONObject().put("type", "auth").put("accessToken", token).toString())
          } catch (e: Exception) {
            /* 下轮看门狗接手 */
          }
        }
      }
    } else {
      try {
        val requestId = java.util.UUID.randomUUID().toString()
        link.socket?.send(JSONObject().put("type", "voice:ticket").put("requestId", requestId).toString())
      } catch (e: Exception) {
        /* 下轮看门狗接手 */
      }
    }
  }

  private fun armWatchdog() {
    handler.removeCallbacks(silenceWatchdog)
    handler.postDelayed(silenceWatchdog, WATCHDOG_MS)
  }

  /**
   * auth lease 主动续期：每 60 秒扫一遍，lease 快到期（<2 分钟）的连接在同一条 socket 上
   * 发 {type:'auth', accessToken} 换证（服务端回 session 帧，不用重连）。
   *
   * 不主动续的话，lease 5 分钟一到：语音 membership 跟着作废（周期性掉语音）、
   * 语音 ticket 拒签 login_required。auth_required 的被动换证只在服务端发难时触发，
   * 语音这两条路径都不经过它，所以必须自己盯（2026-11-10 真机实锤）。
   */
  private val leaseRenewer = object : Runnable {
    override fun run() {
      if (stopped) return
      if (SekaiPass.authenticated) {
        val now = System.currentTimeMillis()
        val due = links.values.any { it.socket != null && it.authExpiresAt > 0 && it.authExpiresAt - now < LEASE_RENEW_MARGIN_MS }
        if (due) {
          SekaiPass.accessToken(false) { token ->
            if (token == null) return@accessToken
            val frame = JSONObject().put("type", "auth").put("accessToken", token).toString()
            // accessToken 的回调在 io 线程：切回主线程再动 link 状态
            handler.post { sendLeaseRenewal(frame) }
          }
        }
      }
      handler.postDelayed(this, LEASE_RENEW_MS)
    }
  }

  /** 给 lease 快到期的连接发换证帧；乐观续 5 分钟，服务端 session 帧回来再校准。 */
  private fun sendLeaseRenewal(frame: String) {
    val now = System.currentTimeMillis()
    for (link in links.values) {
      if (link.socket == null || link.authExpiresAt <= 0) continue
      if (link.authExpiresAt - now >= LEASE_RENEW_MARGIN_MS) continue
      try {
        link.socket?.send(frame)
        link.authExpiresAt = System.currentTimeMillis() + AUTH_LEASE_MS
        Log.i(TAG, "[${link.room}] auth lease 已续期")
      } catch (e: Exception) {
        /* socket 将死：close 回调/兜底线程会收拾 */
      }
    }
  }

  /** 换网络（WiFi ↔ 流量）时立刻催一次，别等 30 秒。 */
  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: android.net.Network) {
      if (stopped) return
      Log.i(TAG, "network available, 催一次重连")
      // 新网络 = 退避重新计时：上一段网络里攒下的 attempt 不该让这次重连等 30 秒
      for (link in links.values) link.attempt = 0
      handler.post(sweep)
      // 网络刚恢复：还挂在旧网络上的僵尸连接（静默超时）立刻拆，别等看门狗的下一个 tick。
      // 同样用 cancel()：对端收不到 close 帧时 close() 的回调永远不来（见 silenceWatchdog）
      handler.post {
        if (stopped) return@post
        val now = System.currentTimeMillis()
        for (link in links.values) {
          val socket = link.socket ?: continue
          if (now - link.lastFrameAt > SILENCE_LIMIT_MS) {
            Log.w(TAG, "[${link.room}] 网络已恢复但连接静默超时，立即重连")
            socket.cancel()
          }
        }
      }
    }
  }

  private var networkRegistered = false

  private fun watchNetwork() {
    if (networkRegistered) return
    try {
      val manager = getSystemService(ConnectivityManager::class.java) ?: return
      manager.registerDefaultNetworkCallback(networkCallback)
      networkRegistered = true
    } catch (e: Exception) {
      Log.w(TAG, "network callback 注册失败: ${e.message}")
    }
  }

  private fun unwatchNetwork() {
    if (!networkRegistered) return
    try {
      getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(networkCallback)
    } catch (e: Exception) {
      /* ignore */
    }
    networkRegistered = false
  }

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
        watchNetwork()
        handler.removeCallbacks(sweep)
        handler.postDelayed(sweep, SWEEP_MS)
        handler.removeCallbacks(leaseRenewer)
        handler.postDelayed(leaseRenewer, LEASE_RENEW_MS)
        armWatchdog()
        return START_STICKY
      }
      else -> {
        // 被系统重启时 intent 是 null：从持久化的启动参数重建，否则永远连不回去
        if (origin.isEmpty()) {
          val saved = recall(this)
          if (saved == null) {
            stopSelf()
            return START_NOT_STICKY
          }
          origin = saved.first
          httpOrigin = origin.replaceFirst("ws", "http").trimEnd('/')
          name = saved.third
          val restored = parseRooms(saved.second)
          if (restored.isEmpty()) {
            stopSelf()
            return START_NOT_STICKY
          }
          startForegroundCompat()
          stopped = false
          running = true
          openAll(restored)
          watchNetwork()
          handler.removeCallbacks(sweep)
          handler.postDelayed(sweep, SWEEP_MS)
          handler.removeCallbacks(leaseRenewer)
          handler.postDelayed(leaseRenewer, LEASE_RENEW_MS)
          armWatchdog()
          return START_STICKY
        }
        startForegroundCompat()
        stopped = false
        running = true
        openAll(links.keys.toList())
        armWatchdog()
        handler.removeCallbacks(leaseRenewer)
        handler.postDelayed(leaseRenewer, LEASE_RENEW_MS)
        return START_STICKY
      }
    }
  }

  override fun onDestroy() {
    instance = null
    stopped = true
    running = false
    unwatchNetwork()
    handler.removeCallbacks(sweep)
    handler.removeCallbacks(leaseRenewer)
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
    rosters.clear()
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
            if (res.code == 429) {
              // 冷却秒数在 body.retryAfter 或 Retry-After 头里；先记闸再重连
              val seconds = try {
                JSONObject(body).optLong("retryAfter", 0L)
              } catch (e: Exception) {
                0L
              }.takeIf { it > 0 }
                ?: res.header("Retry-After")?.toLongOrNull() ?: 0L
              deferReconnect(seconds)
            }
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
      link.connecting = true
      SekaiPass.accessToken(false) { token ->
        link.connecting = false
        if (token == null) {
          // 换不到 token 多半是网络刚变过：等兜底线程再试，别就此躺平
          Log.w(TAG, "拿不到 SEKAI Pass token，稍后重试")
          return@accessToken
        }
        if (stopped || myGen != link.gen) return@accessToken
        openSocket(link, myGen, token, null)
      }
      return
    }
    link.connecting = true
    ensureGuestSession { ok ->
      link.connecting = false
      if (!ok || stopped || myGen != link.gen) return@ensureGuestSession
      openSocket(link, myGen, null, cookie)
    }
  }

  private fun openSocket(link: RoomLink, myGen: Int, token: String?, cookie: String?) {
    // 新 socket = 新一轮会话：服务端会先重放历史再发 ready。
    // everReady 必须在这里清掉，否则「换证」的判定会在新连接的第一个 session 帧上误触发，
    // 把重放的历史当成实时消息弹一堆通知（真机上 2 条变 50 条）。
    link.everReady = false
    link.ready = false
    val url = "$origin/api/room/${Uri.encode(link.room)}/websocket"
    val builder = Request.Builder().url(url).header("origin", WEB_ORIGIN)
    if (cookie != null) builder.header("cookie", cookie)
    val request = builder.build()

    link.lastFrameAt = System.currentTimeMillis()
    link.probeSentAt = 0L
    val socket = okHttp().newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (myGen != link.gen) {
          webSocket.cancel()
          return
        }
        link.attempt = 0
        link.connecting = false
        // 新连接 = 服务端马上重放一份全量在线名单（joined 帧，ready 之前到）。
        // 不先清空的话，断开期间离开的成员会永远留在名单里——只增不减。
        rosters.remove(link.room)
        // 认证态首帧带 token；访客态才发名字。
        // isMobile：OkHttp 的 User-Agent 是通用串，服务端探不出设备形态，
        // 按上游 fa9295fe 的要求自报（连接元数据，与账号身份无关）
        val hello = if (token != null) {
          JSONObject().put("accessToken", token).put("isMobile", true)
        } else {
          JSONObject().put("name", name).put("isMobile", true)
        }
        webSocket.send(hello.toString())
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (myGen != link.gen) return
        link.lastFrameAt = System.currentTimeMillis()
        link.probeSentAt = 0L
        handleFrame(link, text)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (myGen != link.gen) return
        // WS 升级被限流（429，上游 caae885 的20/min 升级限流）：按 Retry-After 推迟
        if (response?.code == 429) {
          deferReconnect(response.header("Retry-After")?.toLongOrNull() ?: 0L)
        }
        Log.w(TAG, "[${link.room}] socket failure: ${t.message}")
        link.socket = null
        link.ready = false
        link.connecting = false
        RelayBus.emitState("down")
        scheduleReconnect(link, myGen)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (myGen != link.gen) return
        link.socket = null
        link.ready = false
        link.connecting = false
        RelayBus.emitState("down")
        scheduleReconnect(link, myGen)
      }
    })
    link.socket = socket
  }

  private fun scheduleReconnect(link: RoomLink, myGen: Int) {
    if (stopped || link.dead || myGen != link.gen) return
    val backoff = minOf(30_000L, 1_000L * (1 shl minOf(link.attempt, 5)))
    link.attempt += 1
    // 与上游 websocket-mgr 同款：退避和服务端冷却取大者
    val delay = maxOf(backoff, retryNotBeforeMs - System.currentTimeMillis())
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
      if (code == "rate_limited" || code == "message_repeated") {
        // reconnectAfter 优先（关帧场景），退化 retryAfter；服务端单位是秒。
        // message_repeated（重复保护冷却）同款进闸
        val seconds = when {
          frame.has("reconnectAfter") -> frame.optLong("reconnectAfter")
          else -> frame.optLong("retryAfter")
        }
        deferReconnect(seconds)
      }
      handleCode(link, code)
      return
    }

    val user = frame.optJSONObject("user")

    // 在线名单：joined / quit / profile 三种增量帧
    if (user != null) {
      val roster = rosters.getOrPut(link.room) { LinkedHashMap() }
      when {
        frame.optString("type") == "profile" || frame.has("joined") -> {
          user.optString("id", "").takeIf { it.isNotEmpty() }?.let { roster[it] = user }
        }
        frame.has("quit") -> {
          frame.optString("userId", "").takeIf { it.isNotEmpty() }?.let { roster.remove(it) }
        }
      }
    }

    // 只有会话帧里的 profile 才是「我」。消息帧带的是发送者的 profile，
    // 用它覆盖 selfId 会把别人的消息当成自己发的——既误判 self，也会吞掉通知。
    if (frame.optString("type") == "session") {
      user?.optString("id", "")?.takeIf { it.isNotEmpty() }?.let { selfId = it }
      frame.optLong("authExpiresAt", 0L).takeIf { it > 0 }?.let { link.authExpiresAt = it }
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
      frame.optLong("authExpiresAt", 0L).takeIf { it > 0 }?.let { link.authExpiresAt = it }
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
            Log.w(TAG, "[${link.room}] token 刷新失败，关掉重连")
            try {
              link.socket?.close(1013, "token refresh failed")
            } catch (e: Exception) {
              /* ignore */
            }
            return@accessToken
          }
          val frame = JSONObject().put("type", "auth").put("accessToken", token).toString()
          links.values.forEach { each -> each.socket?.send(frame) }
        }
      }
      // rate_limited 不在这里关 ready：非关帧的限流（消息冷却）socket 还活着，
      // 打死 ready 会让发送队列卡死（guest 探测回音不是 session 帧，恢复不了）。
      // 冷却由 retryNotBeforeMs 闸负责，关帧场景 socket 自己会关。
      "auth_unavailable", "guest_unavailable" -> {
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
    // 冷却期与未 ready 同待遇：入队等闸放行（冷却中发帧会被服务端关连接）
    if (!link.ready || link.socket == null || System.currentTimeMillis() < retryNotBeforeMs) {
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

  /** 见 companion.sendControl 的注释：只认 ready 的连接，失败由 JS 侧决定怎么办。 */
  private fun sendControlTo(room: String, frameJson: String): Boolean {
    val link = links[room] ?: return false
    if (!link.ready) return false
    val socket = link.socket ?: return false
    return try {
      socket.send(frameJson)
    } catch (e: Exception) {
      false
    }
  }

  /** ready 之前攒下的正文，按序补发（上游在 ready 之前会丢消息）。 */
  private fun flushQueue(link: RoomLink) {
    // 冷却期不放行：消息留在队列里，闸开了由下一次 ready/session 恢复或 sendTo 补发
    if (System.currentTimeMillis() < retryNotBeforeMs) return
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
      val manager = getSystemService(NotificationManager::class.java)
      manager?.notify(notificationId, notification)
      // 只 setGroup 不发 summary，系统不会折叠（每条消息一张卡片刷满通知栏）。
      // 每条消息后更新该房间的折叠卡片，把整组收进一张。
      val lines = MessageNotifier.push(room, notificationId, sender, body)
      MessageNotifier.notifySummary(this, room, lines, MESSAGES_CHANNEL, smallIcon())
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
