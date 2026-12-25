const DELIVERY_WINDOW_MINUTES = Object.freeze([15, 30, 60]);

function invalid() { return Object.assign(new Error('Review the reminder delivery window.'), { code: 'review-required' }); }
function validateDeliveryPolicy(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 4 ||
      !['version', 'maxLatenessMinutes', 'confirmed', 'source'].every((key) => Object.prototype.hasOwnProperty.call(value, key)) ||
      value.version !== 1 || !DELIVERY_WINDOW_MINUTES.includes(value.maxLatenessMinutes) || value.confirmed !== true || value.source !== 'user') throw invalid();
  return { version: 1, maxLatenessMinutes: value.maxLatenessMinutes, confirmed: true, source: 'user' };
}
function milliseconds(value) {
  const result = typeof value === 'string' ? Date.parse(value) : value;
  if (!Number.isSafeInteger(result) || !Number.isFinite(new Date(result).getTime())) throw invalid();
  return result;
}
function deliveryWindow(when, policy) {
  const checked = validateDeliveryPolicy(policy), scheduled = milliseconds(when);
  const expiry = scheduled + checked.maxLatenessMinutes * 60000;
  milliseconds(expiry);
  return { when: new Date(scheduled).toISOString(), expiresAt: new Date(expiry).toISOString() };
}

// Record-only timing eligibility. This does not inspect the OS, register an
// alarm, establish delivery or authorize use of an unavailable native adapter.
function deliveryReadiness(reminder, now = Date.now()) {
  if (reminder?.status === 'cancelled' || reminder?.status === 'cancel-pending') return { status: reminder.status };
  if (!reminder || reminder.confirmed !== true || !Number.isSafeInteger(reminder.intentVersion) || reminder.intentVersion < 1) return { status: 'needs-review' };
  let window, time;
  try { window = deliveryWindow(reminder.when, reminder.deliveryPolicy); time = milliseconds(now); }
  catch { return { status: 'needs-review' }; }
  // An expired intent is not silently revived by a clock change.
  if (reminder.status === 'expired' || time >= Date.parse(window.expiresAt)) return { status: 'expired', ...window };
  return { status: time < Date.parse(window.when) ? 'waiting' : 'due', ...window };
}

module.exports = { DELIVERY_WINDOW_MINUTES, validateDeliveryPolicy, deliveryWindow, deliveryReadiness };
