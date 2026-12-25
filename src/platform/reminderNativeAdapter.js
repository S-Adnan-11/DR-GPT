const TOKEN = /^[a-f0-9]{32}$/;
const LEASE = /^[a-f0-9]{32}\.[1-9][0-9]{0,15}$/;
const WINDOW_MS = 60 * 60 * 1000;
const METHODS = ['permission', 'requestPermission', 'beginLease', 'revokeLease', 'registerOccurrence', 'inspectOccurrences', 'cancelOccurrence', 'postGeneric'];
const unavailable = () => Object.assign(new Error('Device reminders are unavailable or could not be confirmed.'), { code: 'local-reminders-unavailable' });
function exact(value, keys) {
  try { return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key)); }
  catch { return false; }
}
function token(value) { if (typeof value !== 'string' || !TOKEN.test(value)) throw unavailable(); }
function lease(value) { if (typeof value !== 'string' || !LEASE.test(value) || !Number.isSafeInteger(Number(value.split('.')[1]))) throw unavailable(); }
function window(whenMs, expiresAtMs) {
  if (!Number.isSafeInteger(whenMs) || !Number.isSafeInteger(expiresAtMs) || whenMs < 0 || expiresAtMs <= whenMs || expiresAtMs - whenMs > WINDOW_MS) throw unavailable();
}
function createReminderNativeAdapter(nativeModule, { now = Date.now } = {}) {
  const fallback = { apiVersion: 1, qualified: false, bootRecoveryQualified: false, approximateOnly: true, maximumOccurrences: 128, maximumLeaseMs: 5000, maximumLeases: 2 };
  let capabilities = Object.freeze(fallback), ready = false;
  const methods = Object.create(null);
  try {
    const observed = nativeModule?.capabilities(), keys = Object.keys(fallback);
    if (exact(observed, keys)) {
      const snapshot = Object.fromEntries(keys.map((key) => [key, observed[key]]));
      const valid = snapshot.apiVersion === 1 && typeof snapshot.qualified === 'boolean'
        && typeof snapshot.bootRecoveryQualified === 'boolean' && (!snapshot.bootRecoveryQualified || snapshot.qualified)
        && snapshot.approximateOnly === true && snapshot.maximumOccurrences === 128 && snapshot.maximumLeaseMs === 5000 && snapshot.maximumLeases === 2;
      if (valid) {
        for (const name of METHODS) {
          const method = nativeModule[name];
          if (typeof method !== 'function') throw unavailable();
          methods[name] = (...args) => Reflect.apply(method, nativeModule, args);
        }
        capabilities = Object.freeze(snapshot); ready = capabilities.qualified;
      }
    }
  } catch { capabilities = Object.freeze(fallback); ready = false; }
  async function call(method, ...args) {
    if (!ready) throw unavailable();
    try { return await methods[method](...args); } catch { throw unavailable(); }
  }
  function receipt(value, operation, expectedToken, leaseId, whenMs = null, expiresAtMs = null) {
    const keys = ['apiVersion', 'operation', 'token', 'leaseId', 'accepted', 'status', 'whenMs', 'expiresAtMs'];
    if (!exact(value, keys) || value.apiVersion !== 1 || value.operation !== operation || value.token !== expectedToken || value.leaseId !== leaseId
      || value.accepted !== true || value.whenMs !== whenMs || value.expiresAtMs !== expiresAtMs
      || value.status !== { register: 'registration-acknowledged', cancel: 'cancellation-acknowledged', post: 'post-requested' }[operation]) throw unavailable();
    return Object.freeze({ ...value });
  }
  async function permission(method) {
    if (!ready) return 'unavailable';
    const value = await call(method);
    if (!['granted', 'denied', 'channel-blocked', 'unavailable'].includes(value)) throw unavailable();
    return value;
  }
  return {
    // The logical-record/encrypted-journal bridge is deliberately not inferred from native availability.
    available: false,
    capabilities,
    permission: () => permission('permission'),
    requestPermission: () => permission('requestPermission'),
    async list() { return []; },
    async schedule() { throw unavailable(); },
    async cancel() { throw unavailable(); },
    async beginLease(id, durationMs) {
      token(id);
      if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 5000) throw unavailable();
      const value = await call('beginLease', id, durationMs);
      if (!exact(value, ['apiVersion', 'operation', 'token', 'leaseId', 'accepted', 'durationMs']) || value.apiVersion !== 1 || value.operation !== 'begin-lease'
        || value.token !== id || value.accepted !== true || value.durationMs !== durationMs) throw unavailable();
      lease(value.leaseId); if (value.leaseId.split('.')[0] !== id) throw unavailable();
      return Object.freeze({ ...value });
    },
    async revokeLease(leaseId) {
      lease(leaseId);
      const value = await call('revokeLease', leaseId);
      if (!exact(value, ['apiVersion', 'operation', 'token', 'leaseId', 'accepted', 'revoked']) || value.apiVersion !== 1 || value.operation !== 'revoke-lease'
        || value.token !== leaseId.split('.')[0] || value.leaseId !== leaseId || value.accepted !== true || typeof value.revoked !== 'boolean') throw unavailable();
      return Object.freeze({ ...value });
    },
    async registerOccurrence(value, whenMs, expiresAtMs, leaseId) {
      token(value); lease(leaseId); window(whenMs, expiresAtMs);
      if (whenMs <= now()) throw unavailable();
      return receipt(await call('registerOccurrence', value, whenMs, expiresAtMs, leaseId), 'register', value, leaseId, whenMs, expiresAtMs);
    },
    async cancelOccurrence(value, leaseId) {
      token(value); lease(leaseId);
      return receipt(await call('cancelOccurrence', value, leaseId), 'cancel', value, leaseId);
    },
    async postGeneric(value, whenMs, expiresAtMs, leaseId) {
      token(value); lease(leaseId); window(whenMs, expiresAtMs);
      if (now() < whenMs || now() >= expiresAtMs) throw unavailable();
      return receipt(await call('postGeneric', value, whenMs, expiresAtMs, leaseId), 'post', value, leaseId, whenMs, expiresAtMs);
    },
    async inspectOccurrences(tokens) {
      if (!Array.isArray(tokens) || tokens.length > 128 || new Set(tokens).size !== tokens.length) throw unavailable();
      tokens.forEach(token);
      const value = await call('inspectOccurrences', [...tokens]);
      if (!exact(value, ['apiVersion', 'authoritativeAlarmList', 'occurrences']) || value.apiVersion !== 1 || value.authoritativeAlarmList !== false
        || !Array.isArray(value.occurrences) || value.occurrences.length !== tokens.length) throw unavailable();
      const results = value.occurrences.map((entry, index) => {
        if (!exact(entry, ['token', 'pendingIntentExists', 'activeNotification', 'currentProcessRegistrationAcknowledged', 'whenMs', 'expiresAtMs'])
          || entry.token !== tokens[index] || ['pendingIntentExists', 'activeNotification', 'currentProcessRegistrationAcknowledged'].some((key) => typeof entry[key] !== 'boolean')) throw unavailable();
        if (entry.whenMs === null || entry.expiresAtMs === null) {
          if (entry.whenMs !== null || entry.expiresAtMs !== null || entry.currentProcessRegistrationAcknowledged) throw unavailable();
        } else window(entry.whenMs, entry.expiresAtMs);
        return Object.freeze({ ...entry });
      });
      return Object.freeze({ apiVersion: 1, authoritativeAlarmList: false, occurrences: Object.freeze(results) });
    },
  };
}
module.exports = { createReminderNativeAdapter };
