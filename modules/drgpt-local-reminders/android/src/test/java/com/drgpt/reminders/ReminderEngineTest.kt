package com.drgpt.reminders

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.ExecutionException

class ReminderEngineTest {
  private val request = "a".repeat(32)
  private val token = "b".repeat(32)
  private class Clock(var wall: Long = 10000, var elapsed: Long = 100)
  private class Driver : ReminderDriver {
    val pending = mutableMapOf<String, Long>()
    val visible = mutableSetOf<String>()
    var beforeRegister: () -> Unit = {}
    var beforePost: () -> Unit = {}
    var beforeCancel: () -> Unit = {}
    var registerCalls = 0
    var postCalls = 0
    override fun register(token: String, whenMs: Long) { registerCalls++; beforeRegister(); pending[token] = whenMs }
    override fun inspect(tokens: List<String>) = tokens.associateWith { ReminderDriver.Inspection(pending.containsKey(it), visible.contains(it)) }
    override fun cancel(token: String) { beforeCancel(); pending.remove(token); visible.remove(token) }
    override fun postGeneric(token: String) { postCalls++; beforePost(); visible.add(token) }
  }
  private class Setup(val process: ReminderEngine.ProcessState = ReminderEngine.ProcessState(), val driver: Driver = Driver()) {
    val clock = Clock()
    val engine = ReminderEngine(driver, { clock.wall }, { clock.elapsed }, process)
  }
  @Test fun leaseLimitsUseMonotonicTimeAndExpiredIdsCannotBeRevived() {
    val s = Setup(); val first = s.engine.beginLease(request, 5000)
    s.engine.beginLease("c".repeat(32), 5000)
    assertThrows(IllegalArgumentException::class.java) { s.engine.beginLease("d".repeat(32), 1) }
    s.clock.elapsed += 5000
    val next = s.engine.beginLease(request, 5000)
    assertNotEquals(first.leaseId, next.leaseId)
    assertThrows(IllegalArgumentException::class.java) { s.engine.register(token, 11000, 12000, first.leaseId) }
    assertEquals(0, s.driver.registerCalls)
    assertTrue(s.engine.revokeLease(next.leaseId))
    assertFalse(s.engine.revokeLease(next.leaseId))
    assertThrows(IllegalArgumentException::class.java) { s.engine.register(token, 11000, 12000, next.leaseId) }
  }
  @Test fun invalidLeaseAndWindowInputsNeverReachTheDriver() {
    val s = Setup()
    for (duration in listOf(0L, 5001L)) assertThrows(IllegalArgumentException::class.java) { s.engine.beginLease(request, duration) }
    val lease = s.engine.beginLease(request, 5000).leaseId
    for (times in listOf(Pair(10000L, 11000L), Pair(11000L, 11000L), Pair(11000L, 3611001L), Pair(-1L, 11000L))) {
      assertThrows(IllegalArgumentException::class.java) { s.engine.register(token, times.first, times.second, lease) }
    }
    assertThrows(IllegalArgumentException::class.java) { s.engine.register("drgpt:health-record", 11000, 12000, lease) }
    for (value in listOf(Double.NaN, Double.POSITIVE_INFINITY, -1.0, 1.5, 9007199254740992.0)) {
      assertThrows(IllegalArgumentException::class.java) { ReminderLimits.integer(value) }
    }
    assertEquals(0, s.driver.registerCalls)
  }
  @Test fun crossingTheDueInstantDuringRegistrationDoesNotPrematurelyCancelALiveWindow() {
    val s = Setup(); val lease = s.engine.beginLease(request, 5000).leaseId
    s.driver.beforeRegister = { s.clock.wall = 11001 }
    val receipt = s.engine.register(token, 11000, 12000, lease)
    assertEquals("registration-acknowledged", receipt.status)
    assertTrue(s.engine.inspect(listOf(token)).single().currentProcessRegistrationAcknowledged)
  }
  @Test fun tokenIdentityCannotBeReusedWithADifferentTimeWindow() {
    val s = Setup(); val lease = s.engine.beginLease(request, 5000).leaseId
    s.engine.register(token, 11000, 12000, lease)
    assertThrows(IllegalArgumentException::class.java) { s.engine.register(token, 11500, 12500, lease) }
    assertEquals(1, s.driver.registerCalls)
  }
  @Test fun inspectionDistinguishesTokenExistenceFromCurrentProcessAcknowledgement() {
    val s = Setup(); s.driver.pending[token] = 11000
    val inspected = s.engine.inspect(listOf(token)).single()
    assertTrue(inspected.pendingIntentExists)
    assertFalse(inspected.currentProcessRegistrationAcknowledged)
    assertNull(inspected.whenMs)
    assertFalse(inspected.activeNotification)
    assertThrows(IllegalArgumentException::class.java) { s.engine.inspect(listOf(token, token)) }
    assertThrows(IllegalArgumentException::class.java) { s.engine.inspect(List(129) { "%032x".format(it) }) }
  }
  @Test fun registrationCapacityIsBoundedAndCancellationReleasesTheSlotAfterOldLeaseRevocation() {
    val s = Setup(); val lease = s.engine.beginLease(request, 5000).leaseId
    for (n in 0 until 128) s.engine.register("%032x".format(n), 11000, 12000, lease)
    assertThrows(IllegalArgumentException::class.java) { s.engine.register(token, 11000, 12000, lease) }
    s.engine.cancel("%032x".format(0), lease)
    s.engine.revokeLease(lease)
    val next = s.engine.beginLease(request, 5000).leaseId
    s.engine.register(token, 11000, 12000, next)
    assertEquals(128, s.driver.pending.size)
  }
  @Test fun genericPostingUsesAHalfOpenWindowAndUnknownOutcomesAreNotRetried() {
    val s = Setup(); val lease = s.engine.beginLease(request, 5000).leaseId
    assertThrows(IllegalArgumentException::class.java) { s.engine.postGeneric(token, 11000, 12000, lease) }
    s.clock.wall = 11000
    s.driver.beforePost = { throw IllegalStateException("private error text") }
    val error = assertThrows(IllegalStateException::class.java) { s.engine.postGeneric(token, 11000, 12000, lease) }
    assertEquals("post-unconfirmed", error.message)
    assertThrows(IllegalArgumentException::class.java) { s.engine.postGeneric(token, 11000, 12000, lease) }
    assertEquals(1, s.driver.postCalls)
    s.clock.wall = 12000
    assertThrows(IllegalArgumentException::class.java) { s.engine.postGeneric("c".repeat(32), 11000, 12000, lease) }
  }
  @Test fun revokeDoesNotWaitForAnInflightFrameworkCallAndLateRegistrationCannotAcknowledge() {
    val s = Setup(); val lease = s.engine.beginLease(request, 5000).leaseId
    val entered = CountDownLatch(1); val release = CountDownLatch(1)
    s.driver.beforeRegister = { entered.countDown(); check(release.await(2, TimeUnit.SECONDS)) }
    val pool = Executors.newFixedThreadPool(2)
    try {
      val work = pool.submit<ReminderEngine.Receipt> { s.engine.register(token, 11000, 12000, lease) }
      assertTrue(entered.await(2, TimeUnit.SECONDS))
      val revocation = pool.submit<Boolean> { s.engine.revokeLease(lease) }
      // It must complete while the framework call is still blocked, not after its timeout.
      assertTrue(revocation.get(1, TimeUnit.SECONDS))
      release.countDown()
      assertThrows(ExecutionException::class.java) { work.get(2, TimeUnit.SECONDS) }
      assertFalse(s.driver.pending.containsKey(token))
      assertFalse(s.engine.inspect(listOf(token)).single().currentProcessRegistrationAcknowledged)
    } finally { release.countDown(); pool.shutdownNow() }
  }
  @Test fun cancellationRevokesBeforeWaitingForTheOperatingSystemQueue() {
    val s = Setup(); val lease = s.engine.beginLease(request, 5000).leaseId
    val cancelLease = s.engine.beginLease("c".repeat(32), 5000).leaseId
    val entered = CountDownLatch(1); val release = CountDownLatch(1)
    s.driver.beforeRegister = { entered.countDown(); check(release.await(2, TimeUnit.SECONDS)) }
    val pool = Executors.newFixedThreadPool(2)
    try {
      val work = pool.submit<ReminderEngine.Receipt> { s.engine.register(token, 11000, 12000, lease) }
      assertTrue(entered.await(2, TimeUnit.SECONDS))
      val preparation = pool.submit<ReminderEngine.Cancellation> { s.engine.prepareCancellation(token, cancelLease) }
      val intent = preparation.get(1, TimeUnit.SECONDS)
      val cancellation = pool.submit<ReminderEngine.Receipt> { s.engine.completeCancellation(intent) }
      release.countDown()
      assertThrows(ExecutionException::class.java) { work.get(2, TimeUnit.SECONDS) }
      assertEquals("cancellation-acknowledged", cancellation.get(2, TimeUnit.SECONDS).status)
      assertFalse(s.driver.pending.containsKey(token))
      s.clock.wall = 11000
      assertThrows(IllegalArgumentException::class.java) { s.engine.postGeneric(token, 11000, 12000, lease) }
      assertEquals(0, s.driver.postCalls)
    } finally { release.countDown(); pool.shutdownNow() }
  }
  @Test fun anExpiredLeaseDuringPostDoesNotBecomeAConfirmedReceipt() {
    val s = Setup(); val lease = s.engine.beginLease(request, 10).leaseId
    s.clock.wall = 11000; s.driver.beforePost = { s.clock.elapsed += 10 }
    assertThrows(IllegalStateException::class.java) { s.engine.postGeneric(token, 11000, 12000, lease) }
    assertFalse(s.driver.visible.contains(token))
  }
  @Test fun anUnknownRegistrationKeepsPossibleTokenEvidenceWithoutAcknowledgingIt() {
    val s = Setup(); val lease = s.engine.beginLease(request, 5000).leaseId
    s.driver.beforeRegister = { s.driver.pending[token] = 11000; throw IllegalStateException("private platform detail") }
    val failure = assertThrows(IllegalStateException::class.java) { s.engine.register(token, 11000, 12000, lease) }
    assertEquals("registration-unconfirmed", failure.message)
    val inspected = s.engine.inspect(listOf(token)).single()
    assertTrue(inspected.pendingIntentExists); assertFalse(inspected.currentProcessRegistrationAcknowledged)
    s.engine.cancel(token, lease)
    assertFalse(s.driver.pending.containsKey(token))
  }
  @Test fun movingWallClockBackDoesNotExtendALease() {
    val s = Setup(); val lease = s.engine.beginLease(request, 100).leaseId
    s.clock.wall = 1; s.clock.elapsed += 100
    assertThrows(IllegalArgumentException::class.java) { s.engine.register(token, 11000, 12000, lease) }
    assertEquals(0, s.driver.registerCalls)
  }
  @Test fun recreatingTheEngineCannotReviveAnOldLeaseWithTheSameRequestId() {
    val old = Setup(); val stale = old.engine.beginLease(request, 5000).leaseId
    old.engine.close()
    val current = Setup(old.process, old.driver); val active = current.engine.beginLease(request, 5000).leaseId
    assertNotEquals(stale, active)
    assertThrows(IllegalArgumentException::class.java) { current.engine.register(token, 11000, 12000, stale) }
    assertEquals(0, current.driver.registerCalls)
  }
  @Test fun anUnknownPostSurvivesExpiryInspectionAndClockRollback() {
    val s = Setup(); val first = s.engine.beginLease(request, 5000).leaseId
    s.clock.wall = 11000
    s.driver.beforePost = { throw IllegalStateException("unknown post outcome") }
    assertThrows(IllegalStateException::class.java) { s.engine.postGeneric(token, 11000, 12000, first) }
    s.clock.wall = 12000
    val expired = s.engine.inspect(listOf(token)).single()
    assertEquals(11000L, expired.whenMs)
    s.clock.wall = 11001
    s.engine.revokeLease(first)
    val next = s.engine.beginLease(request, 5000).leaseId
    assertThrows(IllegalArgumentException::class.java) { s.engine.postGeneric(token, 11000, 12000, next) }
    assertEquals(1, s.driver.postCalls)
  }
  @Test fun anUnacknowledgedCancellationCannotEraseAnUnknownPost() {
    val s = Setup(); val first = s.engine.beginLease(request, 5000).leaseId
    s.clock.wall = 11000
    s.driver.beforePost = { throw IllegalStateException("unknown post outcome") }
    assertThrows(IllegalStateException::class.java) { s.engine.postGeneric(token, 11000, 12000, first) }
    val cleanup = s.engine.prepareCancellation(token, first)
    s.driver.beforeCancel = { throw IllegalStateException("unknown cancellation outcome") }
    assertThrows(IllegalStateException::class.java) { s.engine.completeCancellation(cleanup) }
    s.engine.revokeLease(first)
    val next = s.engine.beginLease(request, 5000).leaseId
    assertThrows(IllegalArgumentException::class.java) { s.engine.postGeneric(token, 11000, 12000, next) }
    assertEquals(1, s.driver.postCalls)
    s.driver.beforeCancel = {}
    s.engine.cancel(token, next)
    assertNull(s.engine.inspect(listOf(token)).single().whenMs)
  }
  @Test fun aNewLiveIncarnationInvalidatesOlderLeasesBeforeCancellationAcknowledgement() {
    val old = Setup(); val stale = old.engine.beginLease(request, 5000).leaseId
    old.engine.register(token, 11000, 12000, stale)
    val current = Setup(old.process, old.driver)
    val active = current.engine.beginLease(request, 5000).leaseId
    assertEquals("cancellation-acknowledged", current.engine.cancel(token, active).status)
    old.clock.wall = 11000
    assertThrows(IllegalStateException::class.java) { old.engine.postGeneric(token, 11000, 12000, stale) }
    assertThrows(IllegalStateException::class.java) { old.engine.beginLease("d".repeat(32), 5000) }
    assertEquals(0, current.driver.postCalls)
  }
  @Test fun moduleRecreationRetainsUnknownPostHistoryInTheSameProcess() {
    val old = Setup(); val stale = old.engine.beginLease(request, 5000).leaseId
    old.clock.wall = 11000
    old.driver.beforePost = { throw IllegalStateException("unknown post outcome") }
    assertThrows(IllegalStateException::class.java) { old.engine.postGeneric(token, 11000, 12000, stale) }
    old.engine.close()
    val current = Setup(old.process, old.driver); current.clock.wall = 11001
    val active = current.engine.beginLease(request, 5000).leaseId
    assertThrows(IllegalArgumentException::class.java) { current.engine.postGeneric(token, 11000, 12000, active) }
    assertEquals(1, current.driver.postCalls)
  }
}
