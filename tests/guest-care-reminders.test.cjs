const test = require('node:test'), assert = require('node:assert/strict');
const { nextDailyOccurrence, createReminderCoordinator } = require('../src/guest/care/reminders');
test('daily reminders retain the chosen zone during travel and ask about DST gaps/overlaps', () => {
  const daily = { kind: 'daily-wall-clock', hour: 9, minute: 30, timeZone: 'Africa/Lagos' };
  assert.equal(nextDailyOccurrence(daily, '2026-12-16T08:00:00Z').when, '2026-12-16T08:30:00.000Z');
  assert.equal(nextDailyOccurrence(daily, '2026-12-16T10:00:00+09:00').when, '2026-12-16T08:30:00.000Z');
  assert.equal(nextDailyOccurrence(daily, '2026-12-16T08:30:00Z').when, '2026-12-17T08:30:00.000Z');
  const spring = nextDailyOccurrence({ ...daily, timeZone: 'America/New_York', hour: 2, minute: 30 }, '2026-03-08T05:00:00Z');
  assert.equal(spring.status, 'needs-review'); assert.equal(spring.reason, 'nonexistent-local-time');
  const fall = nextDailyOccurrence({ ...daily, timeZone: 'America/New_York', hour: 1, minute: 30 }, '2026-11-01T04:00:00Z');
  assert.equal(fall.status, 'needs-review'); assert.equal(fall.reason, 'ambiguous-local-time');
  assert.equal(nextDailyOccurrence({ ...daily, timeZone: 'America/New_York', hour: 1, minute: 30 }, '2026-11-01T10:00:00Z').when, '2026-11-02T06:30:00.000Z');
});
function setup(status = 'saved') {
  let records = [{ id: 'reminder-1', revision: 1, title: 'Fictional medicine instructions', when: '2026-12-20T08:00:00Z', status, platformId: null }], pending = [];
  const events = [];
  const storage = { async list() { return structuredClone(records); }, async get(id) { return structuredClone(records.find((record) => record.id === id) || null); }, async update(id, change, options) {
    const record = records.find((item) => item.id === id);
    if (!record || options && options.expectedRevision !== record.revision) return false;
    records = records.map((record) => record.id === id ? { ...record, ...change, revision: record.revision + 1 } : record); return true;
  } };
  const platform = { available: true, async list() { return structuredClone(pending); }, async permission() { return 'granted'; }, async schedule(notification) { events.push(['schedule', notification]); pending = pending.filter((item) => item.identifier !== notification.identifier).concat(notification); return notification.identifier; }, async cancel(identifier) { events.push(['cancel', identifier]); pending = pending.filter((item) => item.identifier !== identifier); } };
  const coordinator = () => createReminderCoordinator({ storage, platform, now: () => '2026-12-16T12:00:00Z' });
  return { storage, platform, events, records: () => records, coordinator, setPending: (value) => { pending = value; } };
}
test('save/schedule/restart uses a stable identifier and generic notification without inferring adherence', async () => {
  const s = setup(); await s.coordinator().reconcile(); await s.coordinator().reconcile();
  assert.equal(s.events.filter(([kind]) => kind === 'schedule').length, 1);
  const notification = s.events[0][1]; assert.equal(notification.identifier, 'drgpt:reminder-1'); assert.equal(notification.exact, false);
  assert.equal(JSON.stringify(notification).includes('medicine instructions'), false); assert.equal(s.records()[0].status, 'scheduled'); assert.equal('taken' in s.records()[0], false);
});
test('permission denial and revocation show unavailable and remove an existing pending notification', async () => {
  const s = setup(); await s.coordinator().reconcile(); s.platform.permission = async () => 'denied'; await s.coordinator().reconcile();
  assert.equal(s.records()[0].status, 'unavailable'); assert.ok(s.events.some(([kind]) => kind === 'cancel'));
});
test('cancellation failure remains pending and retry reconciles without rescheduling', async () => {
  const s = setup('cancel-pending'); s.setPending([{ identifier: 'drgpt:reminder-1', when: '2026-12-20T08:00:00Z' }]);
  const cancel = s.platform.cancel; s.platform.cancel = async () => { throw Error('OS unavailable'); }; await s.coordinator().reconcile(); assert.equal(s.records()[0].status, 'cancel-pending');
  s.platform.cancel = cancel; await s.coordinator().reconcile(); assert.equal(s.records()[0].status, 'cancelled'); assert.equal(s.events.some(([kind]) => kind === 'schedule'), false);
});
test('uncertain intent acknowledgement recovers without dispatching a duplicate notification', async () => {
  const s = setup(), update = s.storage.update; let first = true;
  s.storage.update = async (id, patch, options) => { if (first) { first = false; throw Error('write lost'); } return update(id, patch, options); };
  await s.coordinator().reconcile(); assert.equal(s.records()[0].status, 'unavailable'); await s.coordinator().reconcile();
  assert.equal(s.records()[0].status, 'scheduled'); assert.equal(s.events.filter(([kind]) => kind === 'schedule').length, 1);
});
test('a failed post-schedule acknowledgement recovers from durable intent and OS identity without duplicate delivery', async () => {
  const s = setup(), update = s.storage.update; let failed = false;
  s.storage.update = async (id, patch, options) => {
    if (!failed && patch.status === 'scheduled') { failed = true; throw Error('Acknowledgement storage unavailable'); }
    return update(id, patch, options);
  };
  await s.coordinator().reconcile();
  assert.equal(failed, true); assert.equal(s.records()[0].status, 'unavailable');
  assert.equal(s.records()[0].platformId, 'drgpt:reminder-1'); assert.equal(s.events.filter(([kind]) => kind === 'schedule').length, 1);
  await s.coordinator().reconcile();
  assert.equal(s.records()[0].status, 'scheduled'); assert.equal(s.events.filter(([kind]) => kind === 'schedule').length, 1);
});
test('cancellation while permission or schedule is pending cannot be overwritten by stale completion', async () => {
  for (const phase of ['permission', 'schedule']) {
    const s = setup(); let finish;
    const original = s.platform[phase];
    s.platform[phase] = async (...args) => { await new Promise((resolve) => { finish = resolve; }); return original(...args); };
    const work = s.coordinator().reconcile();
    while (!finish) await new Promise((resolve) => setImmediate(resolve));
    await s.storage.update('reminder-1', { status: 'cancel-pending' }); finish(); await work;
    assert.equal(s.records()[0].status, 'cancel-pending');
    if (phase === 'permission') assert.equal(s.events.some(([kind]) => kind === 'schedule'), false);
    else assert.equal(s.events.at(-1)[0], 'cancel');
  }
});
test('past reminders expire and reconciliation never cancels unrelated OS entries', async () => {
  const s = setup(); await s.storage.update('reminder-1', { when: '2026-12-01T08:00:00Z' });
  s.setPending([{ identifier: 'unrelated-entry' }, { identifier: 'drgpt:deleted-record' }]); await s.coordinator().reconcile();
  assert.equal(s.records()[0].status, 'expired'); assert.deepEqual(s.events, [['cancel', 'drgpt:deleted-record']]);
});
test('capability loss preserves unconfirmed OS identifiers through cancellation and past-time recovery', async () => {
  for (const past of [false, true]) {
    const s = setup('scheduled'); const identifier = 'drgpt:reminder-1';
    await s.storage.update('reminder-1', { platformId: identifier, ...(past ? { when: '2026-12-01T08:00:00Z' } : {}) });
    s.platform.available = false; s.platform.permission = async () => 'unavailable';
    s.platform.cancel = async () => { throw Error('Native capability unavailable'); };
    await s.coordinator().reconcile(); assert.equal(s.records()[0].platformId, identifier);
    assert.equal(s.records()[0].status, past ? 'cancel-pending' : 'unavailable');
    if (!past) { await s.storage.update('reminder-1', { status: 'cancel-pending' }); await s.coordinator().reconcile(); }
    assert.equal(s.records()[0].status, 'cancel-pending'); assert.equal(s.records()[0].platformId, identifier);
    assert.equal(s.events.some(([kind]) => kind === 'schedule'), false);
  }
});
test('durable scheduling intent survives a late cancelled dispatch with failed cleanup and an unavailable OS listing', async () => {
  const s = setup(); let finish;
  const schedule = s.platform.schedule;
  s.platform.schedule = async (value) => { await new Promise((resolve) => { finish = resolve; }); return schedule(value); };
  const work = s.coordinator().reconcile(); while (!finish) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.records()[0].platformId, 'drgpt:reminder-1', 'Persist possible identity before any OS dispatch.');
  assert.equal(s.records()[0].status, 'saved', 'An intent is not a scheduling acknowledgement.');
  await s.storage.update('reminder-1', { status: 'cancel-pending' });
  s.platform.cancel = async () => { throw Error('OS unavailable'); };
  finish(); await work;
  s.platform.available = false; s.platform.list = async () => []; s.platform.permission = async () => 'unavailable';
  await s.coordinator().reconcile();
  assert.equal(s.records()[0].status, 'cancel-pending'); assert.equal(s.records()[0].platformId, 'drgpt:reminder-1');
  assert.equal(s.events.filter(([kind]) => kind === 'schedule').length, 1);
});
test('a failed durable scheduling intent prevents OS dispatch', async () => {
  const s = setup(); s.storage.update = async () => { throw Error('Storage unavailable'); };
  await assert.rejects(s.coordinator().reconcile());
  assert.equal(s.events.some(([kind]) => kind === 'schedule'), false);
});
