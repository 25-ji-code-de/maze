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
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * 常驻中继连接。
 *
 * 为什么不用 JS 侧的 WebSocket：App 切后台后进程会被系统挂起，JS 不再跑，
 * 于是收不到消息也就没有通知。这里的连接、解析、通知全在原生层完成，
 * 只要前台服务活着就能收。
 *
 * 协议与 JS 侧一致（见 relay/src/relay.mjs）：
 *   auth → hello → sub(since) → msg/ack/history/upstream，25s 心跳。
 */
class RelayForegroundService : Service() {

  companion object {
    private const val TAG = "NightcordRelay"
    private const val STATUS_CHANNEL = "relay_status"
    private const val MESSAGES_CHANNEL = "relay_messages"
    private const val STATUS_NOTIFICATION_ID = 1001

    /** JS 侧通过 updateViewing 同步：App 在前台且正在看哪个房间。 */
    @Volatile var appActive: Boolean = false
    @Volatile var viewingRoom: String? = null

    @Volatile var running: Boolean = false
      private set

    /** 供 Module 转发 send 帧（App 在前台时发送走这条路，避免两条连接）。 */
    @Volatile
    private var instance: RelayForegroundService? = null

    fun sendFrame(text: String): Boolean = instance?.socket?.send(text) ?: false

    fun start(context: Context, url: String, auth: String, sinceJson: String, identity: String) {
      val intent = Intent(context, RelayForegroundService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_URL, url)
        putExtra(EXTRA_AUTH, auth)
        putExtra(EXTRA_IDENTITY, identity)
        putExtra(EXTRA_SINCE, sinceJson)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
    }

    fun shutdown(context: Context) {
      context.startService(Intent(context, RelayForegroundService::class.java).apply {
        action = ACTION_STOP
      })
    }

    const val ACTION_START = "expo.modules.relayservice.START"
    const val ACTION_STOP = "expo.modules.relayservice.STOP"
    private const val EXTRA_URL = "url"
    private const val EXTRA_AUTH = "auth"
    private const val EXTRA_IDENTITY = "identity"
    private const val EXTRA_SINCE = "since"

    /** 静默看门狗：这么久没收到任何帧就当连接已死，主动拆（与上游服务、JS 侧同值）。 */
    private const val WATCHDOG_MS = 25_000L
    private const val SILENCE_LIMIT_MS = 75_000L

    private const val PREFS = "relay_service"

    /**
     * 记住最后一次启动参数。系统把进程杀掉后用 START_STICKY 拉起的 intent 是 null，
     * 没有这份记录就再也连不回去（参照 UpstreamForegroundService 的做法）。
     */
    private fun remember(context: Context, url: String, auth: String, identity: String) {
      context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        .putString("url", url)
        .putString("auth", auth)
        .putString("identity", identity)
        .apply()
    }

    private fun recall(context: Context): Triple<String, String, String>? {
      val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val url = prefs.getString("url", "").orEmpty()
      if (url.isEmpty()) return null
      return Triple(url, prefs.getString("auth", "").orEmpty(), prefs.getString("identity", "").orEmpty())
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  /** 代际号：重复 start 时旧 socket 的回调与重连必须作废，否则两条连接会互踢。 */
  private var gen = 0
  private var socket: WebSocket? = null
  private var client: OkHttpClient? = null
  private var attempt = 0
  private var stopped = true
  private var url: String = ""
  private var auth: String = ""
  private var identity: String = ""
  /** 最后收到一帧的时间；看门狗靠它识别「协议层 ping 探测不到」的僵尸连接。 */
  private var lastFrameAt = 0L

  /**
   * 静默看门狗：WAN 断而 Wi-Fi 还在时 ping 不会报错，只能应用层兜底。
   * 必须用 cancel() 而不是 close()：close 是礼貌挥手，黑洞连接上等不到对端的 close 帧，
   * onClosed/onFailure 永远不会来，socket 卡住不重连（真机离线 20 分钟，2026-11-09）。
   * cancel() 立即触发 onFailure → scheduleReconnect，不动 gen。
   */
  private val silenceWatchdog = object : Runnable {
    override fun run() {
      if (stopped) return
      val socket = socket ?: return
      if (System.currentTimeMillis() - lastFrameAt > SILENCE_LIMIT_MS) {
        Log.w(TAG, "静默超过 ${SILENCE_LIMIT_MS}ms，看门狗拆连接")
        socket.cancel()
      }
      handler.postDelayed(this, WATCHDOG_MS)
    }
  }

  private fun armWatchdog() {
    handler.removeCallbacks(silenceWatchdog)
    handler.postDelayed(silenceWatchdog, WATCHDOG_MS)
  }

  /** 网络恢复时立刻检查：还挂在旧网络上的僵尸连接（静默超时）马上拆，不等看门狗。 */
  private val networkCallback = object : android.net.ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: android.net.Network) {
      if (stopped) return
      handler.post {
        if (stopped) return@post
        // 新网络 = 退避重新计时：旧网络里攒下的 attempt 不该拖住这次重连
        attempt = 0
        val socket = socket ?: return@post
        if (System.currentTimeMillis() - lastFrameAt > SILENCE_LIMIT_MS) {
          Log.w(TAG, "网络已恢复但连接静默超时，立即重连")
          // cancel() 而非 close()：黑洞连接上 close 的回调永远不来（见 silenceWatchdog）
          socket.cancel()
        }
      }
    }
  }

  private var networkRegistered = false

  private fun watchNetwork() {
    if (networkRegistered) return
    try {
      val manager = getSystemService(android.net.ConnectivityManager::class.java) ?: return
      manager.registerDefaultNetworkCallback(networkCallback)
      networkRegistered = true
    } catch (e: Exception) {
      Log.w(TAG, "network callback 注册失败: ${e.message}")
    }
  }

  private fun unwatchNetwork() {
    if (!networkRegistered) return
    try {
      getSystemService(android.net.ConnectivityManager::class.java)?.unregisterNetworkCallback(networkCallback)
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
        url = intent.getStringExtra(EXTRA_URL) ?: return START_NOT_STICKY
        auth = intent.getStringExtra(EXTRA_AUTH) ?: return START_NOT_STICKY
        identity = intent.getStringExtra(EXTRA_IDENTITY) ?: ""
        val since = parseIntMap(intent.getStringExtra(EXTRA_SINCE))
        remember(this, url, auth, identity)
        startForegroundCompat()
        stopped = false
        running = true
        restart(since)
        watchNetwork()
        armWatchdog()
        return START_STICKY
      }
      else -> {
        // 被系统重启：没有参数就从持久化的启动参数重建，否则再也连不回去
        if (url.isEmpty()) {
          val saved = recall(this) ?: run {
            stopSelf()
            return START_NOT_STICKY
          }
          url = saved.first
          auth = saved.second
          identity = saved.third
        }
        startForegroundCompat()
        stopped = false
        restart(emptyMap())
        watchNetwork()
        armWatchdog()
        return START_STICKY
      }
    }
  }

  override fun onDestroy() {
    instance = null
    stopped = true
    running = false
    unwatchNetwork()
    handler.removeCallbacksAndMessages(null)
    socket?.close(1000, "service stopped")
    socket = null
    client?.dispatcher?.executorService?.shutdown()
    client = null
    RelayBus.emitState("down")
    super.onDestroy()
  }

  // --- 连接 ---------------------------------------------------------------

  /** 停掉现有连接与待重连，换新代际号后重连。 */
  private fun restart(since: Map<String, Int>) {
    gen += 1
    handler.removeCallbacksAndMessages(null)
    client?.dispatcher?.executorService?.shutdown()
    socket?.cancel()
    socket = null
    client = null
    connect(since, gen)
  }

  private fun connect(since: Map<String, Int>, myGen: Int) {
    val request = Request.Builder().url(url).build()
    val ok = OkHttpClient.Builder()
      .pingInterval(25, TimeUnit.SECONDS)
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .build()
    client = ok
    lastFrameAt = System.currentTimeMillis()

    socket = ok.newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (myGen != gen) {
          webSocket.cancel()
          return
        }
        attempt = 0
        val parts = auth.split(":", limit = 2)
        val authFrame = JSONObject().apply {
          put("op", "auth")
          if (parts.size == 2) {
            put("deviceId", parts[0])
            put("token", parts[1])
          }
        }
        webSocket.send(authFrame.toString())
        pendingSince = since
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (myGen != gen) return
        lastFrameAt = System.currentTimeMillis()
        handleFrame(webSocket, text)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (myGen != gen) return
        Log.w(TAG, "socket failure: ${t.message}")
        RelayBus.emitState("down")
        scheduleReconnect(myGen)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (myGen != gen) return
        RelayBus.emitState("down")
        scheduleReconnect(myGen)
      }
    })
  }

  /** auth 之后才知道要订哪些房间：hello 帧里带回当前订阅，再按 since 续流。 */
  private var pendingSince: Map<String, Int> = emptyMap()

  private fun handleFrame(webSocket: WebSocket, text: String) {
    RelayBus.emitFrame(text)
    val frame = try {
      JSONObject(text)
    } catch (e: Exception) {
      return
    }
    when (frame.optString("op")) {
      "hello" -> {
        val roomsJson = frame.optJSONArray("rooms") ?: return
        val rooms = mutableListOf<String>()
        for (i in 0 until roomsJson.length()) rooms.add(roomsJson.getString(i))
        val sinceJson = JSONObject()
        rooms.forEach { sinceJson.put(it, pendingSince[it] ?: 0) }
        val sub = JSONObject().apply {
          put("op", "sub")
          put("rooms", org.json.JSONArray(rooms))
          put("since", sinceJson)
        }
        webSocket.send(sub.toString())
        RelayBus.emitState("up")
      }
      "msg" -> handleMessage(frame)
      else -> Unit
    }
  }

  private fun handleMessage(frame: JSONObject) {
    if (frame.optBoolean("self", false)) return
    val room = frame.optString("room")
    if (appActive && viewingRoom == room) return
    notifyMessage(
      room = room,
      seq = frame.optLong("seq", 0),
      sender = frame.optString("sender"),
      body = frame.optString("body"),
    )
  }

  private fun scheduleReconnect(myGen: Int) {
    if (stopped || myGen != gen) return
    val delay = minOf(30_000L, 1_000L * (1 shl minOf(attempt, 5)))
    attempt += 1
    handler.postDelayed({
      if (!stopped && myGen == gen) connect(pendingSince, gen)
    }, delay)
  }

  // --- 通知 ---------------------------------------------------------------

  private fun startForegroundCompat() {
    ensureChannels()
    val notification = NotificationCompat.Builder(this, STATUS_CHANNEL)
      .setContentTitle("Nightcord")
      .setContentText("正在接收消息")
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

  private fun notifyMessage(room: String, seq: Long, sender: String, body: String) {
    ensureChannels()
    val notificationId = (room.hashCode() * 31 + seq).toInt()
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nightcordapp://room/$room?seq=$seq")).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val pending = PendingIntent.getActivity(
      this,
      notificationId,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val notification = NotificationCompat.Builder(this, MESSAGES_CHANNEL)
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

  /**
   * 通知栏小图标：优先用 expo-notifications 从 assets 生成的品牌图标
   * （Android 只取 alpha 通道染色，所以白色 mark 就是正确用法）。
   * 拿不到就退回系统图标，绝不因为缺资源而崩掉整条通知。
   */
  private fun smallIcon(): Int =
    resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: android.R.drawable.stat_notify_chat

  private fun parseIntMap(raw: String?): Map<String, Int> {
    if (raw.isNullOrEmpty()) return emptyMap()
    return try {
      val json = JSONObject(raw)
      json.keys().asSequence().associateWith { json.optInt(it, 0) }
    } catch (e: Exception) {
      emptyMap()
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // 用户从最近任务里划掉时，别顺手把常驻连接也带走
    super.onTaskRemoved(rootIntent)
  }
}

/** 把 SEKAI 富文本压成通知栏里能看的一行。 */
internal fun preview(body: String, limit: Int = 120): String {
  var text = body
    .replace(Regex("<\\\$SEKAI:[^>]*>"), " ")
    .replace(Regex("\\[[a-zA-Z]+:[^\\]]*\\]"), " ")
    .replace(Regex("\\s+"), " ")
    .trim()
  if (text.isEmpty()) text = "[消息]"
  return if (text.length > limit) text.substring(0, limit - 1) + "…" else text
}
