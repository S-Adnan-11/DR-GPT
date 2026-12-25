package com.drgpt.reminders

internal object ReminderLimits {
  const val MAX_OCCURRENCES = 128
  const val MAX_LEASES = 2
  const val MAX_LEASE_MS = 5000L
  const val MAX_WINDOW_MS = 60L * 60 * 1000
  const val MAX_JS_INTEGER = 9007199254740991L
  private val opaque = Regex("[a-f0-9]{32}")
  private val lease = Regex("[a-f0-9]{32}\\.[1-9][0-9]{0,15}")
  fun token(value: String) { require(opaque.matches(value)) }
  fun leaseId(value: String) { require(lease.matches(value)) }
  fun integer(value: Double): Long {
    require(value.isFinite() && value >= 0 && value <= MAX_JS_INTEGER.toDouble() && value % 1.0 == 0.0)
    return value.toLong()
  }
  fun window(whenMs: Long, expiresAtMs: Long) {
    require(whenMs in 0..MAX_JS_INTEGER && expiresAtMs in 0..MAX_JS_INTEGER)
    require(expiresAtMs > whenMs && expiresAtMs - whenMs <= MAX_WINDOW_MS)
  }
  fun tokens(values: List<String>) {
    require(values.size <= MAX_OCCURRENCES && values.distinct().size == values.size)
    values.forEach(::token)
  }
}
