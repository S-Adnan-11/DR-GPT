package com.drgpt.reminders

import java.util.concurrent.atomic.AtomicLong

internal interface ReminderDriver {
  data class Inspection(val pendingIntentExists: Boolean, val activeNotification: Boolean)
  fun register(token: String, whenMs: Long)
  fun inspect(tokens: List<String>): Map<String, Inspection>
  fun cancel(token: String)
  fun postGeneric(token: String)
}

// RAM-only operation state. Canonical records and dispatch identities belong in the encrypted workspace.
internal class ReminderEngine(
  private val driver: ReminderDriver,
  private val wall: () -> Long,
  private val elapsed: () -> Long,
  private val process: ProcessState = sharedProcess
) {
  companion object {
    private val sharedProcess = ProcessState()
  }
  // One bounded RAM history per process, shared across native module recreation.
  // Tests inject a separate process scope; the application always uses sharedProcess.
  internal class ProcessState {
    internal val state = Any()
    internal val operations = Any()
    internal val generation = AtomicLong()
    internal var incarnation = 0L
    internal val occurrences = mutableMapOf<String, Occurrence>()
  }
  data class Lease(val leaseId: String, val durationMs: Long)
  data class Receipt(val token: String, val operation: String, val status: String, val leaseId: String, val whenMs: Long? = null, val expiresAtMs: Long? = null)
  data class Inspection(val token: String, val pendingIntentExists: Boolean, val activeNotification: Boolean, val currentProcessRegistrationAcknowledged: Boolean, val whenMs: Long?, val expiresAtMs: Long?)
  data class Cancellation internal constructor(val token: String, val leaseId: String)
  private data class LeaseState(val generation: Long, val deadline: Long)
  internal data class Occurrence(val whenMs: Long, val expiresAtMs: Long, var registered: Boolean = false, var postAttempted: Boolean = false)
  private val state get() = process.state
  private val operations get() = process.operations
  private val occurrences get() = process.occurrences
  private val leases = mutableMapOf<String, LeaseState>()
  private val revokedThrough = mutableMapOf<String, Long>()
  private var generation = 0L
  private var closed = false
  private val incarnation = synchronized(state) {
    require(process.incarnation < ReminderLimits.MAX_JS_INTEGER)
    ++process.incarnation
  }

  private fun active() { check(!closed && incarnation == process.incarnation) }

  private fun sweep() {
    leases.entries.removeAll { elapsed() >= it.value.deadline }
    revokedThrough.entries.removeAll { entry -> leases.values.none { it.generation <= entry.value } }
    // Wall-clock expiry must not erase a possible post. Clock rollback cannot authorize a duplicate.
    // Only acknowledged canonical cancellation removes an occurrence from process RAM.
  }
  private fun validLease(id: String): LeaseState {
    ReminderLimits.leaseId(id); sweep(); active()
    return requireNotNull(leases[id])
  }
  private fun authorized(token: String, id: String) {
    val lease = validLease(id)
    require(lease.generation > (revokedThrough[token] ?: 0))
  }
  private fun reserve(token: String, whenMs: Long, expiresAtMs: Long): Occurrence {
    val existing = occurrences[token]
    if (existing != null) { require(existing.whenMs == whenMs && existing.expiresAtMs == expiresAtMs); return existing }
    require((occurrences.keys + revokedThrough.keys).distinct().size < ReminderLimits.MAX_OCCURRENCES || revokedThrough.containsKey(token))
    return Occurrence(whenMs, expiresAtMs).also { occurrences[token] = it }
  }
  fun beginLease(id: String, durationMs: Long): Lease = synchronized(state) {
    ReminderLimits.token(id); sweep(); active()
    require(durationMs in 1..ReminderLimits.MAX_LEASE_MS && leases.size < ReminderLimits.MAX_LEASES)
    val issued = process.generation.incrementAndGet()
    require(issued in 1..ReminderLimits.MAX_JS_INTEGER)
    generation = issued
    val leaseId = "$id.$issued"
    leases[leaseId] = LeaseState(issued, Math.addExact(elapsed(), durationMs))
    Lease(leaseId, durationMs)
  }
  fun revokeLease(id: String): Boolean = synchronized(state) {
    ReminderLimits.leaseId(id); leases.remove(id) != null
  }
  fun close() = synchronized(state) { closed = true; leases.clear(); revokedThrough.clear() }

  fun register(token: String, whenMs: Long, expiresAtMs: Long, leaseId: String): Receipt = synchronized(operations) {
    ReminderLimits.token(token); ReminderLimits.window(whenMs, expiresAtMs)
    synchronized(state) {
      authorized(token, leaseId); require(whenMs > wall())
      val occurrence = reserve(token, whenMs, expiresAtMs)
      require(!occurrence.postAttempted)
      occurrence.registered = false
    }
    // A framework IPC may finish after cancellation. Recheck before acknowledging and clean up uncertain dispatch.
    try { driver.register(token, whenMs) }
    catch (_: Throwable) { throw IllegalStateException("registration-unconfirmed") }
    val accepted = synchronized(state) {
      try {
        authorized(token, leaseId); require(wall() < expiresAtMs)
        requireNotNull(occurrences[token]).registered = true; true
      } catch (_: Throwable) { false }
    }
    if (!accepted) {
      try { driver.cancel(token) } catch (_: Throwable) {}
      throw IllegalStateException("registration-unconfirmed")
    }
    Receipt(token, "register", "registration-acknowledged", leaseId, whenMs, expiresAtMs)
  }

  // Revocation happens before waiting for the OS operation queue; a pending register/post cannot win afterward.
  fun prepareCancellation(token: String, leaseId: String): Cancellation = synchronized(state) {
    ReminderLimits.token(token); validLease(leaseId)
    require((occurrences.keys + revokedThrough.keys).distinct().size < ReminderLimits.MAX_OCCURRENCES || occurrences.containsKey(token) || revokedThrough.containsKey(token))
    revokedThrough[token] = generation
    occurrences[token]?.registered = false
    Cancellation(token, leaseId)
  }
  fun completeCancellation(intent: Cancellation): Receipt = synchronized(operations) {
    synchronized(state) { validLease(intent.leaseId) }
    driver.cancel(intent.token)
    synchronized(state) { validLease(intent.leaseId); occurrences.remove(intent.token) }
    Receipt(intent.token, "cancel", "cancellation-acknowledged", intent.leaseId)
  }
  fun cancel(token: String, leaseId: String): Receipt = completeCancellation(prepareCancellation(token, leaseId))

  fun postGeneric(token: String, whenMs: Long, expiresAtMs: Long, leaseId: String): Receipt = synchronized(operations) {
    ReminderLimits.token(token); ReminderLimits.window(whenMs, expiresAtMs)
    synchronized(state) {
      authorized(token, leaseId); require(wall() >= whenMs && wall() < expiresAtMs)
      val occurrence = reserve(token, whenMs, expiresAtMs)
      require(!occurrence.postAttempted)
      occurrence.postAttempted = true // An unknown framework result is never automatically posted again.
    }
    try { driver.postGeneric(token) } catch (_: Throwable) { throw IllegalStateException("post-unconfirmed") }
    val accepted = synchronized(state) {
      try { authorized(token, leaseId); require(wall() < expiresAtMs); true } catch (_: Throwable) { false }
    }
    if (!accepted) { try { driver.cancel(token) } catch (_: Throwable) {}; throw IllegalStateException("post-unconfirmed") }
    Receipt(token, "post", "post-requested", leaseId, whenMs, expiresAtMs)
  }

  fun inspect(tokens: List<String>): List<Inspection> = synchronized(operations) {
    ReminderLimits.tokens(tokens)
    synchronized(state) { sweep(); active() }
    val observed = driver.inspect(tokens)
    synchronized(state) {
      sweep(); active()
      tokens.map { token ->
        val result = requireNotNull(observed[token])
        val occurrence = occurrences[token]
        Inspection(token, result.pendingIntentExists, result.activeNotification, occurrence?.registered == true,
          occurrence?.whenMs, occurrence?.expiresAtMs)
      }
    }
  }
}
