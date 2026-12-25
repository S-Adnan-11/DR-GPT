const test = require('node:test'), assert = require('node:assert/strict');
const { createWorkspace, validateWorkspace } = require('../src/guest/care/workspace');
const { validateDeliveryPolicy, deliveryWindow, deliveryReadiness } = require('../src/guest/care/deliveryPolicy');
const { createReminderCoordinator } = require('../src/guest/care/reminders');
const now = '2026-12-19T12:00:00.000Z';
const policy = (minutes = 30) => ({ version: 1, maxLatenessMinutes: minutes, confirmed: true, source: 'user' });
function setup(initial = null) {
  let state = initial, serial = 0;
  const adapter = { syntheticOnly: true, persistence: 'browser-fictional', async read() { return structuredClone(state); }, async write(value) { state = structuredClone(value); } };
  return { adapter, stored: () => state, workspace: createWorkspace({ adapter, id: (kind) => `${kind}-${++serial}`, now: () => now }) };
}
const input = (extra = {}) => ({ kind: 'follow-up', title: 'Fictional reminder', when: '2026-12-19T12:10:00Z', timeZone: 'Africa/Lagos', confirmed: true, ...extra });
test('delivery windows require a bounded, separately confirmed user policy with no inferred default', () => {
  assert.deepEqual(validateDeliveryPolicy(policy(15)), policy(15));
  for (const value of [undefined, null, {}, policy(0), policy(90), { ...policy(), confirmed: false }, { ...policy(), source: 'assistant' }, { ...policy(), dose: 'unsupported' }, { ...policy(), version: 2 }]) assert.throws(() => validateDeliveryPolicy(value));
  const original = input(); assert.equal(deliveryReadiness({ ...original, intentVersion: 1 }, now).status, 'needs-review'); assert.equal('deliveryPolicy' in original, false);
});
test('timing preserves the exact instant and uses a half-open confirmed window across midnight and DST', () => {
  const window = deliveryWindow('2026-11-01T01:45:00-04:00', policy(30));
  assert.deepEqual(window, { when: '2026-11-01T05:45:00.000Z', expiresAt: '2026-11-01T06:15:00.000Z' });
  const record = input({ when: window.when, deliveryPolicy: policy(30), intentVersion: 1, status: 'saved' });
  for (const [time, status] of [['2026-11-01T05:44:59.999Z', 'waiting'], [window.when, 'due'], ['2026-11-01T06:14:59.999Z', 'due'], [window.expiresAt, 'expired']]) assert.equal(deliveryReadiness(record, time).status, status);
  assert.equal(deliveryWindow('2026-12-31T23:50:00Z', policy(15)).expiresAt, '2027-01-01T00:05:00.000Z');
  assert.equal(deliveryReadiness({ ...record, status: 'expired' }, '2026-11-01T05:00:00Z').status, 'expired');
  assert.equal(deliveryReadiness({ ...record, status: 'cancel-pending' }, window.when).status, 'cancel-pending');
});
test('earlier schema-one reminders remain readable without adding a window or intent during hydration', async () => {
  const s = setup(); await s.workspace.saveReminder(input()); const old = await s.adapter.read(); delete old.reminders[0].intentVersion;
  await s.adapter.write(old); const before = JSON.stringify(old), reopened = createWorkspace({ adapter: s.adapter });
  const state = await reopened.load(); assert.equal(state.status, 'ready'); assert.equal(deliveryReadiness(state.reminders[0], now).status, 'needs-review');
  assert.equal(JSON.stringify(s.stored()), before); assert.equal('deliveryPolicy' in state.reminders[0], false);
});
test('explicit policy edits change intent version while internal scheduling acknowledgements do not', async () => {
  const { workspace: w } = setup(); await w.saveReminder(input({ deliveryPolicy: policy() })); let record = w.snapshot().reminders[0];
  assert.equal(record.intentVersion, 1); const selected = record.deliveryPolicy;
  assert.equal(await w.reminderStorage.update(record.id, { status: 'unavailable' }, { expectedRevision: record.revision }), true);
  record = w.snapshot().reminders[0]; assert.equal(record.intentVersion, 1);
  await w.updateReminder(record.id, { confirmed: true, title: 'Edited fictional reminder' });
  record = w.snapshot().reminders[0]; assert.equal(record.intentVersion, 2); assert.deepEqual(record.deliveryPolicy, selected);
  await w.updateReminder(record.id, { confirmed: true, deliveryPolicy: null }); assert.equal('deliveryPolicy' in w.snapshot().reminders[0], false);
  await assert.rejects(w.updateReminder(record.id, { confirmed: true, cancelled: 'false' }), { code: 'invalid' });
});
test('failed or forged policy confirmation cannot replace a saved plan or introduce verified provenance', async () => {
  const { workspace: w, adapter } = setup(); await w.saveReminder(input()); const record = w.snapshot().reminders[0];
  await assert.rejects(w.updateReminder(record.id, { confirmed: true, deliveryPolicy: { ...policy(), source: 'ocr' } }));
  assert.equal('deliveryPolicy' in w.snapshot().reminders[0], false);
  const corrupt = await adapter.read(); corrupt.reminders[0].deliveryPolicy = policy(); delete corrupt.reminders[0].intentVersion;
  assert.throws(() => validateWorkspace(corrupt), { code: 'unreadable' }); await adapter.write(corrupt);
  const reopened = createWorkspace({ adapter }); assert.equal((await reopened.load()).status, 'unreadable');
  await assert.rejects(reopened.saveReminder(input({ title: 'Replacement' }))); assert.deepEqual(await adapter.read(), corrupt);
});
test('a newly reviewed due window is saved as a plan but never sent through the legacy scheduling interface', async () => {
  const { workspace: w } = setup(); await w.saveReminder(input({ when: '2026-12-19T11:50:00Z', deliveryPolicy: policy(30) }));
  const record = w.snapshot().reminders[0]; assert.equal(record.status, 'saved'); assert.equal(deliveryReadiness(record, now).status, 'due');
  const events = [], platform = { available: true, async permission() { return 'granted'; }, async list() { return []; }, async schedule() { events.push('schedule'); }, async cancel() { events.push('cancel'); } };
  await createReminderCoordinator({ storage: w.reminderStorage, platform, now: () => now }).reconcile();
  assert.equal(w.snapshot().reminders[0].status, 'unavailable'); assert.deepEqual(events, []);
  assert.equal(w.snapshot().reminders[0].platformId, null);
  await createReminderCoordinator({ storage: w.reminderStorage, platform, now: () => '2026-12-19T12:20:00Z' }).reconcile();
  assert.equal(w.snapshot().reminders[0].status, 'expired'); assert.deepEqual(events, []);
});
test('clock rollback cannot revive an expired intent, including when retained device cleanup fails', async () => {
  for (const windowed of [false, true]) {
    const { workspace: w } = setup(); await w.saveReminder(input({ when: '2026-12-19T11:00:00Z', ...(windowed ? { deliveryPolicy: policy(30) } : {}) }));
    let record = w.snapshot().reminders[0]; assert.equal(record.status, 'expired');
    const events = [], platform = { available: true, async permission() { return 'granted'; }, async list() { return []; }, async schedule() { events.push('schedule'); }, async cancel() { events.push('cancel'); } };
    await createReminderCoordinator({ storage: w.reminderStorage, platform, now: () => '2026-12-19T11:15:00Z' }).reconcile();
    assert.equal(w.snapshot().reminders[0].status, 'expired');
    record = w.snapshot().reminders[0]; await w.reminderStorage.update(record.id, { platformId: `drgpt:${record.id}` }, { expectedRevision: record.revision });
    platform.cancel = async () => { throw Error('OS unavailable'); };
    await createReminderCoordinator({ storage: w.reminderStorage, platform, now: () => '2026-12-19T10:55:00Z' }).reconcile();
    assert.equal(w.snapshot().reminders[0].status, 'cancel-pending'); assert.equal(w.snapshot().reminders[0].platformId, `drgpt:${record.id}`);
    platform.cancel = async () => { events.push('cancel'); };
    await createReminderCoordinator({ storage: w.reminderStorage, platform, now: () => '2026-12-19T10:50:00Z' }).reconcile();
    assert.equal(w.snapshot().reminders[0].status, 'cancelled'); assert.deepEqual(events, ['cancel']);
    assert.equal(w.snapshot().reminders[0].intentVersion, 1);
    await w.updateReminder(record.id, { confirmed: true, when: '2026-12-19T13:00:00Z' });
    assert.equal(w.snapshot().reminders[0].intentVersion, 2); assert.equal(w.snapshot().reminders[0].status, 'saved');
  }
});
test('reviewing a delivery window cleans incompatible legacy requests without cancelling the new desired intent', async () => {
  for (const firstCancelFails of [false, true]) {
    const { workspace: w } = setup(); await w.saveReminder(input()); const record = w.snapshot().reminders[0], events = []; let pending = [];
    const platform = { available: true, async permission() { return 'granted'; }, async list() { return structuredClone(pending); }, async schedule(value) { events.push('schedule'); pending = [value]; return value.identifier; }, async cancel() { events.push('cancel'); pending = []; } };
    const reconcile = () => createReminderCoordinator({ storage: w.reminderStorage, platform, now: () => now }).reconcile();
    await reconcile(); assert.equal(w.snapshot().reminders[0].status, 'scheduled');
    await w.updateReminder(record.id, { confirmed: true, deliveryPolicy: policy() });
    const cancel = platform.cancel; if (firstCancelFails) platform.cancel = async () => { throw Error('OS unavailable'); };
    await reconcile(); assert.equal(w.snapshot().reminders[0].status, 'unavailable'); assert.equal(w.snapshot().reminders[0].intentVersion, 2);
    assert.equal(w.snapshot().reminders[0].platformId, firstCancelFails ? `drgpt:${record.id}` : null);
    platform.cancel = cancel; await reconcile();
    assert.deepEqual(events, ['schedule', 'cancel']); assert.equal(pending.length, 0); assert.equal(w.snapshot().reminders[0].platformId, null);
    assert.equal(w.snapshot().reminders[0].status, 'unavailable'); assert.equal(deliveryReadiness(w.snapshot().reminders[0], now).status, 'waiting');
  }
});
test('visit timing changes and clear-all invalidate delivery intent while retaining pending cleanup', async () => {
  const { workspace: w } = setup(); await w.createVisit({ title: 'Fictional visit', when: '2026-12-19T13:00:00Z' }); const visit = w.snapshot().visits[0];
  await w.saveReminder(input({ kind: 'visit', visitId: visit.id, deliveryPolicy: policy() })); const before = w.snapshot().reminders[0];
  await w.updateVisit(visit.id, { when: '2026-12-20T13:00:00Z' }); let record = w.snapshot().reminders[0];
  assert.equal(record.status, 'cancel-pending'); assert.equal(record.intentVersion, before.intentVersion + 1);
  await w.clear(); record = w.snapshot().reminders[0]; assert.equal(record.intentVersion, before.intentVersion + 2); assert.equal(record.title, 'Removed reminder');
});
