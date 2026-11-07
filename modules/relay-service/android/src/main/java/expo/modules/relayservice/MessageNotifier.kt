package expo.modules.relayservice

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import java.util.ArrayDeque

/**
 * 按房间聚合消息通知。
 *
 * 只 setGroup 不发 group summary 的话，系统不会把同房间的通知折叠成一组，
 * 消息一多通知栏就被刷满（实测 SOG06 上每条都是独立卡片）。
 * 这里维护每个房间最近几条消息，发/更新一条 summary 把同组子通知折叠起来。
 *
 * 线程安全：push/clear 可能同时被两个前台服务的 WS 回调线程调用。
 */
object MessageNotifier {

  /** 折叠视图里最多展示的行数。 */
  private const val MAX_LINES = 7

  /** 每个房间待折叠的近期消息行（"发送者: 预览"）。 */
  private val recent = HashMap<String, ArrayDeque<String>>()

  /** 每个房间已发出的子通知 id，进房间时要整体清掉。 */
  private val issuedIds = HashMap<String, MutableSet<Int>>()

  /** summary 与子通知的 id 命名空间分开，避免撞上。 */
  fun summaryId(room: String): Int = "summary:$room".hashCode()

  /**
   * 记录一条子通知并返回该房间折叠视图应显示的全部行。
   * 只维护内存状态，不发通知本身（子通知由各服务自己发）。
   */
  @Synchronized
  fun push(room: String, childId: Int, sender: String, body: String): List<String> {
    issuedIds.getOrPut(room) { mutableSetOf() }.add(childId)
    val line = "${sender.ifEmpty { "?" }}: ${body.lineSequence().first().take(60)}"
    val queue = recent.getOrPut(room) { ArrayDeque() }
    queue.addLast(line)
    while (queue.size > MAX_LINES) queue.removeFirst()
    return queue.toList()
  }

  /** 发/更新某房间的 group summary，把同组子通知折叠成一张卡片。 */
  fun notifySummary(
    ctx: Context,
    room: String,
    lines: List<String>,
    channel: String,
    smallIcon: Int,
  ) {
    if (lines.isEmpty()) return
    val manager = ctx.getSystemService(NotificationManager::class.java) ?: return
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nightcordapp://room/$room")).apply {
      setPackage(ctx.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val pending = PendingIntent.getActivity(
      ctx,
      summaryId(room),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val style = NotificationCompat.InboxStyle()
    lines.takeLast(MAX_LINES - 2).forEach { style.addLine(it) }
    val notification = NotificationCompat.Builder(ctx, channel)
      .setContentTitle(room)
      .setContentText(lines.last())
      .setStyle(style)
      .setSmallIcon(smallIcon)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setContentIntent(pending)
      .setGroup("room:$room")
      .setGroupSummary(true)
      .setNumber(lines.size)
      .build()
    try {
      manager.notify(summaryId(room), notification)
    } catch (e: SecurityException) {
      // 无 POST_NOTIFICATIONS 权限：子通知那层已经 log 过，这里静默跳过
    }
  }

  /** 用户进了某个房间：清掉该房间的全部子通知和折叠卡片，并丢弃聚合状态。 */
  @Synchronized
  fun clear(ctx: Context, room: String) {
    val manager = ctx.getSystemService(NotificationManager::class.java) ?: return
    issuedIds.remove(room)?.forEach { manager.cancel(it) }
    manager.cancel(summaryId(room))
    recent.remove(room)
  }
}
