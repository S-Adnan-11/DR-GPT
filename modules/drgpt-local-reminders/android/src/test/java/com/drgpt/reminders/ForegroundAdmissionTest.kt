package com.drgpt.reminders

import org.junit.Assert.*
import org.junit.Test

class ForegroundAdmissionTest {
  @Test fun noActivityOrMissingResumeNeverAdmitsAPrompt() {
    val policy = ForegroundAdmission(); val activity = Any()
    assertNull(policy.capture(activity, false, false)); assertNull(policy.capture(null, false, false))
    policy.resume(null)
    assertNull(policy.capture(activity, false, false))
  }
  @Test fun aResumedActivityTicketRequiresTheSameLiveActivityAtDispatch() {
    val policy = ForegroundAdmission(); val activity = Any()
    policy.resume(activity)
    val ticket = requireNotNull(policy.capture(activity, false, false))
    assertTrue(policy.accepts(ticket, activity, false, false))
    assertFalse(policy.accepts(ticket, Any(), false, false)); assertFalse(policy.accepts(ticket, null, false, false))
    assertFalse(policy.accepts(ticket, activity, true, false)); assertFalse(policy.accepts(ticket, activity, false, true))
    assertNull(policy.capture(activity, true, false)); assertNull(policy.capture(activity, false, true))
  }
  @Test fun pauseAndResumeCannotReviveAQueuedPermissionGesture() {
    val policy = ForegroundAdmission(); val activity = Any()
    policy.resume(activity)
    val stale = requireNotNull(policy.capture(activity, false, false))
    policy.pause()
    assertFalse(policy.accepts(stale, activity, false, false))
    policy.resume(activity)
    assertFalse(policy.accepts(stale, activity, false, false))
    val fresh = requireNotNull(policy.capture(activity, false, false))
    assertTrue(policy.accepts(fresh, activity, false, false))
  }
  @Test fun activityReplacementInvalidatesTheOldTicket() {
    val policy = ForegroundAdmission(); val old = Any(); val current = Any()
    policy.resume(old)
    val stale = requireNotNull(policy.capture(old, false, false))
    policy.resume(current)
    assertFalse(policy.accepts(stale, old, false, false)); assertFalse(policy.accepts(stale, current, false, false))
    assertNull(policy.capture(old, false, false)); assertNotNull(policy.capture(current, false, false))
  }
  @Test fun moduleDestructionCannotBeUndoneByALateForegroundCallback() {
    val policy = ForegroundAdmission(); val activity = Any()
    policy.resume(activity)
    val stale = requireNotNull(policy.capture(activity, false, false))
    policy.close(); policy.resume(activity)
    assertFalse(policy.accepts(stale, activity, false, false)); assertNull(policy.capture(activity, false, false))
  }
  @Test fun losingTheCurrentActivityInvalidatesThePriorResume() {
    val policy = ForegroundAdmission(); val activity = Any()
    policy.resume(activity)
    val stale = requireNotNull(policy.capture(activity, false, false))
    policy.resume(null)
    assertFalse(policy.accepts(stale, activity, false, false)); assertNull(policy.capture(activity, false, false))
  }
}
