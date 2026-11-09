package expo.modules.relayservice

import android.content.Context
import android.util.Base64
import android.util.Log
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * SEKAI Pass（id.nightcord.de5.net）会话。整个 App 只有这一份，原生服务与 JS 共用。
 *
 * 为什么放在原生而不是 JS：
 *   - 上游的 auth lease 只有 5 分钟（backend/src/identity.ts 的 AUTH_LEASE_MS），
 *     到点必须换 token，否则会被 auth_required 踢；
 *   - refresh token **每次刷新都轮换**，旧的立即失效。
 * 这两条加起来意味着 token 只能有一个持有者：App 切后台 JS 被挂起时，必须还能刷新
 * 并把新的 refresh token 落盘。让 JS 持有就会出现「放一会儿后台回来发现登不上了」。
 *
 * 所有网络操作都排在**单线程 executor** 上：refresh token 轮换决定了两次刷新绝不能并发，
 * 串行化本身就是去重。主线程永远不会阻塞，调用方一律走回调。
 *
 * 凭据只落在应用私有目录（SharedPreferences，MODE_PRIVATE），不进日志、不回显全文。
 */
object SekaiPass {
  private const val TAG = "NightcordPass"
  private const val ISSUER = "https://id.nightcord.de5.net"
  private const val CLIENT_ID = "app_4KzPe6jetRqlb1JItEWxxoNK"
  /**
   * 包名深链回调（Amia：IdP 不认自定义 scheme，但接受包名写法）。
   * 浏览器授权后被系统送回来，MainActivity 拦截后交给 LoginCallbackBridge。
   * 这个串必须在 IdP 侧给 CLIENT_ID 注册得一模一样。
   */
  private const val REDIRECT_URI = "uk.nightcord.mobile://oauth/callback"
  private const val SCOPE = "openid profile"
  /** 与网页端一致：过期前 5 分钟就当过期，别让上游先发现。 */
  private const val EXPIRY_MARGIN_MS = 5 * 60 * 1000L
  private const val PREFS = "sekai_pass"

  data class User(val sub: String, val displayName: String, val avatarUrl: String?, val bio: String)

  private val io = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "sekai-pass").apply { isDaemon = true }
  }

  @Volatile private var access = ""
  @Volatile private var refresh = ""
  @Volatile private var expiresAt = 0L
  @Volatile private var user: User? = null
  @Volatile private var appContext: Context? = null
  @Volatile private var client: OkHttpClient? = null

  fun attach(context: Context) {
    if (appContext == null) {
      appContext = context.applicationContext
      load()
    }
  }

  val authenticated: Boolean get() = refresh.isNotEmpty()

  fun state(): Map<String, Any?> {
    val current = user
    return mapOf(
      "authenticated" to authenticated,
      "displayName" to (current?.displayName ?: ""),
      "sub" to (current?.sub ?: ""),
      "avatarUrl" to current?.avatarUrl,
      "expiresAt" to expiresAt,
    )
  }

  // --- 登录 ---------------------------------------------------------------

  /** 生成 PKCE 对（verifier 自己留着，challenge 发出去）。 */
  fun createPkce(): Pair<String, String> {
    val verifier = randomToken(32)
    val digest = java.security.MessageDigest.getInstance("SHA-256")
      .digest(verifier.toByteArray(Charsets.US_ASCII))
    val challenge = Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    return verifier to challenge
  }

  fun createState(): String = randomToken(16)

  private fun randomToken(bytes: Int): String {
    val buffer = ByteArray(bytes)
    java.security.SecureRandom().nextBytes(buffer)
    return Base64.encodeToString(buffer, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
  }

  fun authorizeUrl(state: String, challenge: String): String =
    android.net.Uri.parse("$ISSUER/oauth/authorize").buildUpon()
      .appendQueryParameter("response_type", "code")
      .appendQueryParameter("client_id", CLIENT_ID)
      .appendQueryParameter("redirect_uri", REDIRECT_URI)
      .appendQueryParameter("scope", SCOPE)
      .appendQueryParameter("state", state)
      .appendQueryParameter("code_challenge", challenge)
      .appendQueryParameter("code_challenge_method", "S256")
      .build()
      .toString()

  /** 授权码换 token，成功后立刻落盘（refresh 会轮换）。 */
  fun exchangeCode(code: String, verifier: String, onDone: (Boolean, String) -> Unit) {
    io.execute {
      val (ok, body) = post(
        "$ISSUER/oauth/token",
        FormBody.Builder()
          .add("grant_type", "authorization_code")
          .add("client_id", CLIENT_ID)
          .add("redirect_uri", REDIRECT_URI)
          .add("code", code)
          .add("code_verifier", verifier)
          .build(),
      )
      if (!ok || !store(JSONObject(body))) {
        Log.w(TAG, "exchange failed: $body")
        return@execute onDone(false, "换 token 失败")
      }
      val userOk = fetchUser()
      onDone(userOk, if (userOk) "登录成功" else "已拿到 token，但取账号信息失败")
    }
  }

  // --- token --------------------------------------------------------------

  /**
   * 有效 access token；快过期就先刷新。
   * @param force 上游报 auth_required 时强制换一次，别拿缓存去撞
   */
  fun accessToken(force: Boolean = false, onDone: (String?) -> Unit) {
    val cached = access
    if (!force && cached.isNotEmpty() && System.currentTimeMillis() < expiresAt - EXPIRY_MARGIN_MS) {
      onDone(cached)
      return
    }
    if (refresh.isEmpty()) {
      onDone(null)
      return
    }
    io.execute {
      // 无论哪一步炸掉都必须回调：onDone 不归会让调用方的 connecting 标志永远卡住，
      // 重连彻底停摆、界面停在「连接中」（真机实锤：200 + 非 JSON 的拦截页会让
      // JSONObject 构造抛异常，异常被 executor 静默吞掉，onDone 永远不来）
      try {
        // 排到队尾时前一次刷新可能已经完成，那就直接用，别拿新的 refresh token 再刷一次
        val fresh = access
        if (!force && fresh.isNotEmpty() && System.currentTimeMillis() < expiresAt - EXPIRY_MARGIN_MS) {
          return@execute onDone(fresh)
        }
        onDone(if (refreshBlocking()) access else null)
      } catch (e: Exception) {
        Log.w(TAG, "token refresh crashed: ${e.message}")
        onDone(null)
      }
    }
  }

  private fun refreshBlocking(): Boolean {
    val token = refresh
    if (token.isEmpty()) return false
    val (ok, body) = post(
      "$ISSUER/oauth/token",
      FormBody.Builder()
        .add("grant_type", "refresh_token")
        .add("client_id", CLIENT_ID)
        .add("refresh_token", token)
        .build(),
    )
    if (!ok) {
      Log.w(TAG, "refresh failed: $body")
      return false
    }
    val stored = try {
      store(JSONObject(body))
    } catch (e: Exception) {
      // 200 不等于 JSON：热点拦截页/网关报错页都会走到这
      Log.w(TAG, "token response not JSON: ${e.message}")
      false
    }
    if (stored) Log.i(TAG, "token refreshed until ${java.util.Date(expiresAt)}")
    return stored
  }

  private fun store(json: JSONObject): Boolean {
    val nextAccess = json.optString("access_token", "")
    if (nextAccess.isEmpty()) return false
    access = nextAccess
    // refresh token 每次都换新的；拿不到就沿用旧的
    json.optString("refresh_token", "").takeIf { it.isNotEmpty() }?.let { refresh = it }
    val seconds = json.optLong("expires_in", 3600L)
    expiresAt = System.currentTimeMillis() + seconds * 1000
    save()
    return true
  }

  private fun fetchUser(): Boolean {
    val token = access
    if (token.isEmpty()) return false
    val request = Request.Builder()
      .url("$ISSUER/oauth/userinfo")
      .header("authorization", "Bearer $token")
      .get()
      .build()
    return try {
      http().newCall(request).execute().use { res ->
        if (!res.isSuccessful) return false
        val json = JSONObject(res.body?.string().orEmpty())
        val sub = json.optString("sub", "")
        if (sub.isEmpty()) return false
        val avatar = json.optString("picture", "").ifEmpty { json.optString("avatar_url", "") }
        user = User(
          sub = sub,
          displayName = firstString(json, "name", "display_name", "preferred_username", "username")
            .ifEmpty { sub },
          avatarUrl = avatar.ifEmpty { null },
          bio = firstString(json, "bio"),
        )
        save()
        true
      }
    } catch (e: Exception) {
      Log.w(TAG, "userinfo failed: ${e.message}")
      false
    }
  }

  /** 登出：best-effort 撤销 refresh token，然后清本地。 */
  fun logout(onDone: (Boolean) -> Unit = {}) {
    val token = refresh
    access = ""
    refresh = ""
    expiresAt = 0
    user = null
    save()
    if (token.isEmpty()) {
      onDone(true)
      return
    }
    io.execute {
      // 撤销失败也照样清本地：本地已经没有凭据了，留着空跑没意义
      post(
        "$ISSUER/oauth/revoke",
        FormBody.Builder()
          .add("token", token)
          .add("token_type_hint", "refresh_token")
          .add("client_id", CLIENT_ID)
          .build(),
      )
      onDone(true)
    }
  }

  // --- 存储 ---------------------------------------------------------------

  private fun load() {
    val ctx = appContext ?: return
    val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    access = prefs.getString("access", "").orEmpty()
    refresh = prefs.getString("refresh", "").orEmpty()
    expiresAt = prefs.getLong("expiresAt", 0)
    val sub = prefs.getString("sub", "").orEmpty()
    if (sub.isNotEmpty()) {
      user = User(
        sub = sub,
        displayName = prefs.getString("displayName", "").orEmpty(),
        avatarUrl = prefs.getString("avatarUrl", null),
        bio = prefs.getString("bio", "").orEmpty(),
      )
    }
  }

  private fun save() {
    val ctx = appContext ?: return
    val current = user
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putString("access", access)
      .putString("refresh", refresh)
      .putLong("expiresAt", expiresAt)
      .putString("sub", current?.sub ?: "")
      .putString("displayName", current?.displayName ?: "")
      .putString("avatarUrl", current?.avatarUrl)
      .putString("bio", current?.bio ?: "")
      .apply()
  }

  // --- HTTP ---------------------------------------------------------------

  private fun http(): OkHttpClient {
    client?.let { return it }
    val built = OkHttpClient.Builder()
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(20, TimeUnit.SECONDS)
      .build()
    client = built
    return built
  }

  /** 阻塞 POST；**只能在 io 线程上调**。返回 (是否成功, 响应体)。 */
  private fun post(url: String, form: FormBody): Pair<Boolean, String> {
    val request = Request.Builder().url(url).post(form).build()
    return try {
      http().newCall(request).execute().use { response ->
        val body = response.body?.string().orEmpty()
        (response.isSuccessful) to (if (response.isSuccessful) body else body)
      }
    } catch (e: Exception) {
      false to (e.message ?: "network error")
    }
  }

  private fun firstString(json: JSONObject, vararg keys: String): String {
    for (key in keys) {
      val value = json.optString(key, "")
      if (value.isNotEmpty()) return value
    }
    return ""
  }
}
