package com.drgpt.reminders

import java.lang.ref.WeakReference

// Fed by Expo's public activity lifecycle callbacks; no React-specific context cast is required.
internal class ForegroundAdmission {
  internal data class Ticket(val generation: Long, val activity: Any)
  private var generation = 0L
  private var resumed: WeakReference<Any>? = null
  private var closed = false

  @Synchronized fun resume(activity: Any?) {
    if (closed) return
    generation++
    resumed = activity?.let { WeakReference(it) }
  }
  @Synchronized fun pause() { generation++; resumed = null }
  @Synchronized fun close() { closed = true; generation++; resumed = null }
  private fun usable(activity: Any?, finishing: Boolean, destroyed: Boolean) =
    !closed && activity != null && !finishing && !destroyed && resumed?.get() === activity

  @Synchronized fun capture(activity: Any?, finishing: Boolean, destroyed: Boolean): Ticket? =
    if (usable(activity, finishing, destroyed)) Ticket(generation, requireNotNull(activity)) else null

  @Synchronized fun accepts(ticket: Ticket, current: Any?, finishing: Boolean, destroyed: Boolean): Boolean =
    ticket.generation == generation && ticket.activity === current && usable(current, finishing, destroyed)
}
