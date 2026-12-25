package com.drgpt.reminders

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

internal class FrameworkReminderDriver(private val context: Context) : ReminderDriver {
  companion object {
    const val CHANNEL_ID = "drgpt-saved-reminders-v1"
    fun action(context: Context) = context.packageName + ".LOCAL_REMINDER_DUE"
    fun data(token: String): Uri = Uri.Builder().scheme("drgpt-reminder").authority("occurrence").appendPath(token).build()
  }
  private val alarms get() = requireNotNull(context.getSystemService(AlarmManager::class.java))
  private val notifications get() = requireNotNull(context.getSystemService(NotificationManager::class.java))
  private fun tag(token: String) = "drgpt-reminder/$token"
  private fun intent(token: String) = Intent(context, ReminderAlarmReceiver::class.java)
    .setAction(action(context)).setData(data(token)).setPackage(context.packageName)
  private fun pending(token: String, create: Boolean): PendingIntent? = PendingIntent.getBroadcast(context, 0, intent(token),
    PendingIntent.FLAG_IMMUTABLE or if (create) PendingIntent.FLAG_UPDATE_CURRENT else PendingIntent.FLAG_NO_CREATE)

  fun permission(): String {
    if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return "denied"
    if (!notifications.areNotificationsEnabled()) return "denied"
    if (Build.VERSION.SDK_INT >= 26 && notifications.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE) return "channel-blocked"
    return "granted"
  }
  fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= 26) notifications.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, context.getString(R.string.drgpt_reminder_channel), NotificationManager.IMPORTANCE_DEFAULT).apply {
        description = context.getString(R.string.drgpt_reminder_channel_description)
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        enableVibration(false)
      })
  }
  override fun register(token: String, whenMs: Long) {
    require(permission() == "granted")
    ensureChannel()
    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, whenMs, requireNotNull(pending(token, true)))
  }
  override fun inspect(tokens: List<String>): Map<String, ReminderDriver.Inspection> {
    val active = notifications.activeNotifications.mapNotNull { it.tag }.toSet()
    return tokens.associateWith { token -> ReminderDriver.Inspection(pending(token, false) != null, active.contains(tag(token))) }
  }
  override fun cancel(token: String) {
    pending(token, false)?.let { alarm -> alarms.cancel(alarm); alarm.cancel() }
    notifications.cancel(tag(token), 0)
  }
  @Suppress("DEPRECATION")
  override fun postGeneric(token: String) {
    require(permission() == "granted"); ensureChannel()
    val launch = requireNotNull(context.packageManager.getLaunchIntentForPackage(context.packageName))
    require(launch.component?.packageName == context.packageName)
    launch.setData(data(token)).putExtra("drgptReminderOpen", true)
    val open = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    fun builder() = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL_ID) else Notification.Builder(context)
    val publicVersion = builder().setSmallIcon(R.drawable.drgpt_reminder_icon)
      .setContentTitle(context.getString(R.string.drgpt_reminder_title))
      .setContentText(context.getString(R.string.drgpt_reminder_body)).build()
    val notification = builder().setSmallIcon(R.drawable.drgpt_reminder_icon)
      .setContentTitle(context.getString(R.string.drgpt_reminder_title))
      .setContentText(context.getString(R.string.drgpt_reminder_body))
      .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(publicVersion)
      .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).build()
    notifications.notify(tag(token), 0, notification)
  }
}
