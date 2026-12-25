package com.drgpt.reminders

import android.Manifest
import android.content.Context
import android.os.Build
import android.os.SystemClock
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class LocalRemindersModule : Module() {
  companion object {
    const val QUALIFIED = false
    const val BOOT_RECOVERY_QUALIFIED = false
    private const val ERROR = "Device reminders are unavailable or could not be confirmed."
  }
  private val destroyed = AtomicBoolean(false)
  private val permissionPending = AtomicBoolean(false)
  private val foreground = ForegroundAdmission()
  private val sequence = AtomicLong()
  private val pending = ConcurrentHashMap<Long, Once>()
  private val worker = ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, ArrayBlockingQueue<Runnable>(128))
  private val context: Context get() = requireNotNull(appContext.reactContext).applicationContext
  private val driver by lazy { FrameworkReminderDriver(context) }
  private val engineState = lazy { ReminderEngine(driver, System::currentTimeMillis, SystemClock::elapsedRealtime) }
  private val engine get() = engineState.value

  private class Once(private val promise: Promise) {
    private val settled = AtomicBoolean(false)
    fun resolve(value: Any?) { if (settled.compareAndSet(false, true)) promise.resolve(value) }
    fun reject() { if (settled.compareAndSet(false, true)) promise.reject("E_LOCAL_REMINDERS", ERROR, null) }
  }
  private fun enabled() { check(QUALIFIED && !destroyed.get()) }
  private fun sync(work: () -> Any?): Any? = try { enabled(); work() } catch (_: Throwable) { throw CodedException("E_LOCAL_REMINDERS", ERROR, null) }
  private fun dispatch(promise: Promise, work: () -> Any?) {
    val once = Once(promise)
    try {
      enabled()
      val id = sequence.incrementAndGet(); pending[id] = once
      try { worker.execute { try { enabled(); once.resolve(work()) } catch (_: Throwable) { once.reject() } finally { pending.remove(id) } } }
      catch (_: Throwable) { pending.remove(id); once.reject() }
    } catch (_: Throwable) { once.reject() }
  }
  private fun receipt(result: ReminderEngine.Receipt): Map<String, Any?> = mapOf(
    "apiVersion" to 1, "operation" to result.operation, "token" to result.token, "leaseId" to result.leaseId,
    "accepted" to true, "status" to result.status, "whenMs" to result.whenMs, "expiresAtMs" to result.expiresAtMs
  )

  override fun definition() = ModuleDefinition {
    Name("DRGPTLocalReminders")
    OnActivityEntersForeground { foreground.resume(appContext.currentActivity) }
    OnActivityEntersBackground { foreground.pause() }
    OnActivityDestroys { foreground.pause() }
    OnUserLeavesActivity { foreground.pause() }
    OnDestroy {
      destroyed.set(true)
      foreground.close()
      if (engineState.isInitialized()) engine.close()
      pending.values.forEach { it.reject() }; pending.clear(); worker.shutdownNow()
    }
    Function("capabilities") {
      mapOf("apiVersion" to 1, "qualified" to QUALIFIED, "bootRecoveryQualified" to BOOT_RECOVERY_QUALIFIED,
        "approximateOnly" to true, "maximumOccurrences" to ReminderLimits.MAX_OCCURRENCES,
        "maximumLeaseMs" to ReminderLimits.MAX_LEASE_MS, "maximumLeases" to ReminderLimits.MAX_LEASES)
    }
    Function("permission") { if (!QUALIFIED || destroyed.get()) "unavailable" else try { driver.permission() } catch (_: Throwable) { "unavailable" } }
    AsyncFunction("requestPermission") { promise: Promise ->
      if (!QUALIFIED || destroyed.get()) { promise.resolve("unavailable"); return@AsyncFunction }
      val once = Once(promise)
      if (!permissionPending.compareAndSet(false, true)) { once.reject(); return@AsyncFunction }
      val id = sequence.incrementAndGet(); pending[id] = once
      try {
        val activity = requireNotNull(appContext.currentActivity)
        val admission = requireNotNull(foreground.capture(activity, activity.isFinishing, activity.isDestroyed))
        activity.runOnUiThread {
          try {
            enabled()
            require(foreground.accepts(admission, appContext.currentActivity, activity.isFinishing, activity.isDestroyed))
            if (Build.VERSION.SDK_INT < 33) {
              once.resolve(driver.permission()); pending.remove(id); permissionPending.set(false)
            } else {
              val permissions = requireNotNull(appContext.permissions)
              require(permissions.isPermissionPresentInManifest(Manifest.permission.POST_NOTIFICATIONS))
              driver.ensureChannel()
              permissions.askForPermissions({ _ ->
                try { enabled(); once.resolve(driver.permission()) } catch (_: Throwable) { once.reject() }
                finally { pending.remove(id); permissionPending.set(false) }
              }, Manifest.permission.POST_NOTIFICATIONS)
            }
          } catch (_: Throwable) { pending.remove(id); permissionPending.set(false); once.reject() }
        }
      } catch (_: Throwable) { pending.remove(id); permissionPending.set(false); once.reject() }
    }
    Function("beginLease") { id: String, durationMs: Double -> sync {
      val result = engine.beginLease(id, ReminderLimits.integer(durationMs))
      mapOf("apiVersion" to 1, "operation" to "begin-lease", "token" to id, "leaseId" to result.leaseId,
        "accepted" to true, "durationMs" to result.durationMs)
    } }
    Function("revokeLease") { id: String -> sync {
      val revoked = engine.revokeLease(id)
      mapOf("apiVersion" to 1, "operation" to "revoke-lease", "token" to id.substringBefore('.'), "leaseId" to id,
        "accepted" to true, "revoked" to revoked)
    } }
    AsyncFunction("registerOccurrence") { token: String, whenMs: Double, expiresAtMs: Double, leaseId: String, promise: Promise ->
      dispatch(promise) { receipt(engine.register(token, ReminderLimits.integer(whenMs), ReminderLimits.integer(expiresAtMs), leaseId)) }
    }
    AsyncFunction("cancelOccurrence") { token: String, leaseId: String, promise: Promise ->
      try {
        enabled()
        val intent = engine.prepareCancellation(token, leaseId)
        dispatch(promise) { receipt(engine.completeCancellation(intent)) }
      } catch (_: Throwable) { Once(promise).reject() }
    }
    AsyncFunction("postGeneric") { token: String, whenMs: Double, expiresAtMs: Double, leaseId: String, promise: Promise ->
      dispatch(promise) { receipt(engine.postGeneric(token, ReminderLimits.integer(whenMs), ReminderLimits.integer(expiresAtMs), leaseId)) }
    }
    AsyncFunction("inspectOccurrences") { tokens: List<String>, promise: Promise -> dispatch(promise) {
      mapOf("apiVersion" to 1, "authoritativeAlarmList" to false, "occurrences" to engine.inspect(tokens).map { result ->
        mapOf("token" to result.token, "pendingIntentExists" to result.pendingIntentExists,
          "activeNotification" to result.activeNotification, "currentProcessRegistrationAcknowledged" to result.currentProcessRegistrationAcknowledged,
          "whenMs" to result.whenMs, "expiresAtMs" to result.expiresAtMs)
      })
    } }
  }
}
