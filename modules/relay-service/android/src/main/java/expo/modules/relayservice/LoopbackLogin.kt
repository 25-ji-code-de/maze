package expo.modules.relayservice

import android.util.Log
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder

/**
 * OAuth 回调的本地回环监听。
 *
 * IdP 只接受 https 或 `http://localhost` 作为回调（自定义 scheme 一律拒绝），
 * 所以手机上最省事的形状就是在本机开一个端口，等浏览器把 code 送回来——
 * 不需要任何服务器参与登录。
 *
 * 三个坑，都踩过：
 *   1. 浏览器把 `localhost` 解析成 `127.0.0.1` 还是 `::1` 不确定，所以两个地址各开
 *      一条监听，而且**必须各有一个 accept 线程**——在一条 socket 上 accept() 是阻塞的，
 *      串行轮询会让另一个地址的连接一直排在队列里，浏览器就"卡住"了；
 *   2. 只绑回环地址，绝不绑 0.0.0.0：授权码不该出现在局域网里；
 *   3. 写完之后要显式 shutdownOutput，否则有些客户端会等不到 EOF 一直转圈。
 */
object LoopbackLogin {
  private const val TAG = "NightcordPass"
  private const val PORT = 53682
  private const val PATH = "/callback"
  /** 命中回调之后再撑一会儿，把浏览器可能并发/重试的连接也答掉。 */
  private const val LINGER_MS = 2_000L

  private val sockets = mutableListOf<ServerSocket>()
  private val acceptors = mutableListOf<Thread>()

  @Volatile private var onQuery: ((Map<String, String>) -> Unit)? = null

  /** @return 是否至少绑定成功一个回环地址 */
  @Synchronized
  fun start(onQuery: (Map<String, String>) -> Unit): Boolean {
    stop()
    this.onQuery = onQuery

    for (address in listOf("127.0.0.1", "::1")) {
      try {
        val socket = ServerSocket()
        socket.reuseAddress = true
        socket.bind(InetSocketAddress(InetAddress.getByName(address), PORT))
        sockets.add(socket)
        Log.i(TAG, "loopback listening on $address:$PORT")
      } catch (e: Exception) {
        // IPv6 未必可用；只要有一个能接就行
        Log.w(TAG, "loopback bind $address failed: ${e.message}")
      }
    }
    if (sockets.isEmpty()) return false

    // 每个地址一条 accept 线程：accept() 是阻塞的，共用一条线程会让另一个地址饿死
    for (socket in sockets) {
      val thread = Thread({ acceptLoop(socket) }, "sekai-pass-loopback")
      thread.isDaemon = true
      acceptors.add(thread)
      thread.start()
    }
    return true
  }

  @Synchronized
  fun stop() {
    onQuery = null
    for (socket in sockets) {
      try {
        socket.close()
      } catch (e: Exception) {
        /* ignore */
      }
    }
    sockets.clear()
    for (thread in acceptors) thread.interrupt()
    acceptors.clear()
  }

  private fun acceptLoop(socket: ServerSocket) {
    while (!socket.isClosed) {
      val connection = try {
        socket.accept()
      } catch (e: Exception) {
        // close() 会让 accept() 抛异常，这是正常退出路径
        return
      }
      try {
        serve(connection)
      } catch (e: Exception) {
        Log.w(TAG, "loopback serve: ${e.message}")
      } finally {
        try {
          connection.close()
        } catch (e: Exception) {
          /* ignore */
        }
      }
    }
  }

  private fun serve(connection: Socket) {
    connection.soTimeout = 5000
    val reader = BufferedReader(InputStreamReader(connection.getInputStream(), Charsets.UTF_8))
    val requestLine = reader.readLine().orEmpty()
    // 把余下的请求头读完，否则响应可能被浏览器当成半截
    while (true) {
      val line = reader.readLine() ?: break
      if (line.isEmpty()) break
    }

    val target = requestLine.split(' ').getOrNull(1).orEmpty()
    val query = parseQuery(target)
    val matched = query.containsKey("code") || query.containsKey("error")
    write(connection.getOutputStream(), page(query, target, matched))

    if (!matched) return
    // 先把结果交出去，再延迟收摊：浏览器常常还会补一个连接（预连接/重试）
    val handler = onQuery
    onQuery = null
    handler?.invoke(query)
    Thread {
      Thread.sleep(LINGER_MS)
      stop()
    }.apply { isDaemon = true }.start()
  }

  private fun parseQuery(target: String): Map<String, String> {
    val index = target.indexOf('?')
    if (index < 0) return emptyMap()
    val out = mutableMapOf<String, String>()
    for (pair in target.substring(index + 1).split('&')) {
      if (pair.isEmpty()) continue
      val eq = pair.indexOf('=')
      if (eq <= 0) continue
      try {
        out[URLDecoder.decode(pair.substring(0, eq), "UTF-8")] =
          URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
      } catch (e: Exception) {
        /* 单个参数坏掉不影响别的 */
      }
    }
    return out
  }

  private fun write(stream: OutputStream, html: String) {
    val body = html.toByteArray(Charsets.UTF_8)
    val head = buildString {
      append("HTTP/1.1 200 OK\r\n")
      append("Content-Type: text/html; charset=utf-8\r\n")
      append("Content-Length: ${body.size}\r\n")
      append("Cache-Control: no-store\r\n")
      append("Connection: close\r\n\r\n")
    }
    try {
      stream.write(head.toByteArray(Charsets.US_ASCII))
      stream.write(body)
      stream.flush()
    } catch (e: Exception) {
      /* 浏览器提前断开无所谓 */
    }
  }

  private fun page(query: Map<String, String>, target: String, matched: Boolean): String {
    val error = query["error"]
    val title = when {
      !matched -> "这不是登录回调"
      error != null -> "登录未完成"
      else -> "登录完成"
    }
    val detail = when {
      !matched -> "这个地址只用来接收 SEKAI Pass 的登录回调。"
      error != null -> "授权方返回：$error"
      else -> "可以回到 Maze 了，这个页面可以关掉。"
    }
    return """
      <!doctype html>
      <html lang="zh"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>$title</title>
      <style>
        html,body{height:100%;margin:0}
        body{display:flex;align-items:center;justify-content:center;
             background:#50476a;color:#fff;
             font:15px/1.6 system-ui,sans-serif;text-align:center;padding:24px}
        h1{font-size:20px;font-weight:600;margin:0 0 8px}
        p{margin:0;color:#bdbdbd;word-break:break-all}
      </style></head>
      <body><div><h1>$title</h1><p>$detail</p></div></body></html>
    """.trimIndent()
  }
}
