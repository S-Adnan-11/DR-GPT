package com.drgpt.reminders

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class ReminderAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    // Delivery/boot authorization and the encrypted occurrence journal are not integrated.
    // A broadcast is never permission to post a notification or start a service.
    if (!LocalRemindersModule.QUALIFIED || !LocalRemindersModule.BOOT_RECOVERY_QUALIFIED) return
    if (intent.action != FrameworkReminderDriver.action(context)) return
    val value = intent.data ?: return
    if (value.scheme != "drgpt-reminder" || value.host != "occurrence" || value.pathSegments.size != 1) return
    try { ReminderLimits.token(value.lastPathSegment ?: return) } catch (_: Throwable) { return }
    // Deliberately unavailable until a canonical, generation-checked delivery bridge is qualified.
  }
}
