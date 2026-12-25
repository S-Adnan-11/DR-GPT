const test = require('node:test'), assert = require('node:assert/strict');
const { createReminderNativeAdapter } = require('../src/platform/reminderNativeAdapter');
const token = 'b'.repeat(32), request = 'a'.repeat(32), leaseId = `${request}.1`;
function fixture(changes = {}) {
  const calls = [];
  const receipt = (operation, value, lease, whenMs = null, expiresAtMs = null) => ({ apiVersion: 1, operation, token: value, leaseId: lease, accepted: true, status: { register: 'registration-acknowledged', cancel: 'cancellation-acknowledged', post: 'post-requested' }[operation], whenMs, expiresAtMs });
  const native = {
    capabilities: () => ({ apiVersion: 1, qualified: true, bootRecoveryQualified: false, approximateOnly: true, maximumOccurrences: 128, maximumLeaseMs: 5000, maximumLeases: 2 }),
    permission: () => { calls.push('permission'); return 'granted'; }, requestPermission: async () => { calls.push('prompt'); return 'denied'; },
    beginLease: (id, durationMs) => ({ apiVersion: 1, operation: 'begin-lease', token: id, leaseId: `${id}.1`, accepted: true, durationMs }),
    revokeLease: (id) => ({ apiVersion: 1, operation: 'revoke-lease', token: id.split('.')[0], leaseId: id, accepted: true, revoked: true }),
    registerOccurrence: async (value, whenMs, expiresAtMs, lease) => { calls.push('register'); return receipt('register', value, lease, whenMs, expiresAtMs); },
    cancelOccurrence: async (value, lease) => { calls.push('cancel'); return receipt('cancel', value, lease); },
    postGeneric: async (value, whenMs, expiresAtMs, lease) => { calls.push('post'); return receipt('post', value, lease, whenMs, expiresAtMs); },
    inspectOccurrences: async (tokens) => ({ apiVersion: 1, authoritativeAlarmList: false, occurrences: tokens.map((value) => ({ token: value, pendingIntentExists: true, activeNotification: false, currentProcessRegistrationAcknowledged: false, whenMs: null, expiresAtMs: null })) }),
    ...changes,
  };
  return { calls, native, adapter: createReminderNativeAdapter(native, { now: () => 10000 }) };
}
test('absent/unqualified native modules cannot schedule or request permission', async () => {
  for (const native of [null, fixture({ capabilities: () => ({ apiVersion: 1, qualified: false, bootRecoveryQualified: false, approximateOnly: true, maximumOccurrences: 128, maximumLeaseMs: 5000, maximumLeases: 2 }) }).native]) {
    const adapter = createReminderNativeAdapter(native);
    assert.equal(adapter.available, false); assert.equal(await adapter.permission(), 'unavailable'); assert.equal(await adapter.requestPermission(), 'unavailable');
    await assert.rejects(adapter.beginLease(request, 5000)); await assert.rejects(adapter.registerOccurrence(token, 20000, 30000, leaseId));
  }
});
test('legacy logical-record methods stay unavailable despite a qualified primitive fixture', async () => {
  const s = fixture(); assert.equal(s.adapter.available, false); assert.deepEqual(await s.adapter.list(), []);
  await assert.rejects(s.adapter.schedule({ identifier: 'drgpt:record' })); await assert.rejects(s.adapter.cancel('drgpt:record'));
  assert.deepEqual(s.calls, []);
});
test('strict token/time/lease limits reject malformed or sensitive-shaped input before dispatch', async () => {
  const s = fixture();
  for (const value of ['drgpt:reminder-1', 'Name: medicine', 'a'.repeat(31), 'A'.repeat(32)]) await assert.rejects(s.adapter.registerOccurrence(value, 20000, 30000, leaseId));
  for (const [when, expiry] of [[10000, 20000], [20000, 20000], [20000, 3620001], [NaN, 30000], [20000.5, 30000], [20000, Infinity]]) await assert.rejects(s.adapter.registerOccurrence(token, when, expiry, leaseId));
  await assert.rejects(s.adapter.beginLease(request, 5001)); await assert.rejects(s.adapter.registerOccurrence(token, 20000, 30000, request));
  assert.deepEqual(s.calls, []);
});
test('native acknowledgement has exact matching identity/window and cannot claim delivery', async () => {
  const s = fixture();
  assert.equal((await s.adapter.beginLease(request, 5000)).leaseId, leaseId);
  assert.equal((await s.adapter.registerOccurrence(token, 20000, 30000, leaseId)).status, 'registration-acknowledged');
  assert.equal((await s.adapter.cancelOccurrence(token, leaseId)).status, 'cancellation-acknowledged');
  assert.equal((await s.adapter.postGeneric(token, 10000, 11000, leaseId)).status, 'post-requested');
  const bad = fixture({ registerOccurrence: async () => ({ apiVersion: 1, operation: 'register', token, leaseId, accepted: true, status: 'delivered', whenMs: 20000, expiresAtMs: 30000 }) });
  await assert.rejects(bad.adapter.registerOccurrence(token, 20000, 30000, leaseId));
});
test('unknown/stale/extra fields and rejected acknowledgement cannot become accepted actions', async () => {
  for (const patch of [{ token: 'c'.repeat(32) }, { whenMs: 21000 }, { leaseId: `${request}.2` }, { accepted: false }, { title: 'private label' }]) {
    const s = fixture({ registerOccurrence: async () => ({ apiVersion: 1, operation: 'register', token, leaseId, accepted: true, status: 'registration-acknowledged', whenMs: 20000, expiresAtMs: 30000, ...patch }) });
    await assert.rejects(s.adapter.registerOccurrence(token, 20000, 30000, leaseId));
  }
});
test('inspection is a bounded supplied-token query and never an authoritative alarm list', async () => {
  const s = fixture(), inspected = await s.adapter.inspectOccurrences([token]);
  assert.equal(inspected.authoritativeAlarmList, false); assert.equal(inspected.occurrences[0].pendingIntentExists, true);
  assert.equal(inspected.occurrences[0].currentProcessRegistrationAcknowledged, false); assert.equal(inspected.occurrences[0].whenMs, null);
  await assert.rejects(s.adapter.inspectOccurrences([token, token])); await assert.rejects(s.adapter.inspectOccurrences(Array.from({ length: 129 }, (_, n) => n.toString(16).padStart(32, '0'))));
  const fabricated = fixture({ inspectOccurrences: async () => ({ apiVersion: 1, authoritativeAlarmList: true, occurrences: [] }) });
  await assert.rejects(fabricated.adapter.inspectOccurrences([]));
});
test('posting is bounded to the live half-open window and errors do not expose native details', async () => {
  const s = fixture(); await assert.rejects(s.adapter.postGeneric(token, 11000, 12000, leaseId)); await assert.rejects(s.adapter.postGeneric(token, 9000, 10000, leaseId));
  const failed = fixture({ registerOccurrence: async () => { throw new Error('private data from platform'); } });
  await assert.rejects(failed.adapter.registerOccurrence(token, 20000, 30000, leaseId), (error) => !error.message.includes('private data') && error.code === 'local-reminders-unavailable');
});
test('a throwing native proxy method getter leaves startup and permission unavailable', async () => {
  const s = fixture();
  Object.defineProperty(s.native, 'beginLease', { get() { throw new Error('private proxy detail'); } });
  let adapter;
  assert.doesNotThrow(() => { adapter = createReminderNativeAdapter(s.native); });
  assert.equal(adapter.capabilities.qualified, false); assert.equal(adapter.available, false);
  assert.equal(await adapter.permission(), 'unavailable'); assert.equal(await adapter.requestPermission(), 'unavailable');
  await assert.rejects(adapter.beginLease(request, 1000), (error) => error.code === 'local-reminders-unavailable' && !error.message.includes('private proxy'));
  assert.deepEqual(s.calls, []);
});
test('throwing capability fields cannot escape the unavailable startup facade', async () => {
  const native = fixture().native;
  const capabilities = native.capabilities();
  Object.defineProperty(capabilities, 'qualified', { enumerable: true, get() { throw new Error('private capability detail'); } });
  native.capabilities = () => capabilities;
  let adapter; assert.doesNotThrow(() => { adapter = createReminderNativeAdapter(native); });
  assert.equal(adapter.capabilities.qualified, false); assert.equal(await adapter.permission(), 'unavailable');
});
