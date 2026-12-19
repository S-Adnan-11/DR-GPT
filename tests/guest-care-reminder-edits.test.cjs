const test = require('node:test'), assert = require('node:assert/strict');
const { createWorkspace } = require('../src/guest/care/workspace');
function setup() {
  let state = null, serial = 0;
  return createWorkspace({ id: (kind) => `${kind}-${++serial}`, now: () => '2026-12-18T12:00:00Z', adapter: { syntheticOnly: true, persistence: 'browser-fictional', async read() { return state; }, async write(value) { state = structuredClone(value); } } });
}
test('confirmed medicine edits preserve identity and independently confirmed reminder times', async () => {
  const w = setup(); await w.saveMedication({ name: 'Fictional medicine', instructions: 'User-entered fictional instructions', confirmed: true });
  const medication = w.snapshot().medications[0];
  await w.saveReminder({ kind: 'medication', medicationId: medication.id, title: 'Fictional reminder', when: '2026-12-21T08:00:00Z', confirmed: true });
  const reminder = w.snapshot().reminders[0];
  await w.updateMedication(medication.id, { name: 'Edited fictional name', instructions: '', confirmed: true });
  assert.equal(w.snapshot().medications[0].id, medication.id); assert.equal(w.snapshot().medications[0].clinicallyVerified, false);
  assert.deepEqual(w.snapshot().reminders[0], reminder);
  await assert.rejects(w.updateMedication(medication.id, { name: 'Unconfirmed' }), { code: 'confirmation-required' });
  await assert.rejects(w.updateMedication(medication.id, { confirmed: true, dose: 'unsupported' }), { code: 'confirmation-required' });
  await assert.rejects(w.updateMedication(medication.id, { confirmed: true, instructions: undefined }), { code: 'invalid' });
});
test('visit timing changes invalidate only visit alarms and stale scheduler acknowledgements cannot revive them', async () => {
  const w = setup(); await w.createVisit({ title: 'Fictional visit', when: '2026-12-21T08:00:00Z', timeZone: 'Africa/Lagos' }); const visit = w.snapshot().visits[0];
  for (const kind of ['visit', 'follow-up']) await w.saveReminder({ visitId: visit.id, kind, title: `Fictional ${kind}`, when: '2026-12-21T07:00:00Z', confirmed: true });
  const [alarm, followup] = w.snapshot().reminders;
  await w.updateVisit(visit.id, { title: 'A new title' }); assert.equal(w.snapshot().reminders[0].revision, alarm.revision);
  await w.updateVisit(visit.id, { when: '2026-12-22T08:00:00Z' });
  assert.equal(w.snapshot().reminders[0].status, 'cancel-pending'); assert.deepEqual(w.snapshot().reminders[1], followup);
  assert.equal(await w.reminderStorage.update(alarm.id, { status: 'scheduled', platformId: `drgpt:${alarm.id}` }, { expectedRevision: alarm.revision }), false);
});
test('completion removes obsolete visit alarms; cancellation removes all explicitly attached reminder requests', async () => {
  for (const status of ['completed', 'cancelled']) {
    const w = setup(); await w.createVisit({ title: 'Fictional visit' }); const visit = w.snapshot().visits[0];
    for (const kind of ['visit', 'follow-up']) await w.saveReminder({ visitId: visit.id, kind, title: `Fictional ${kind}`, when: '2026-12-21T08:00:00Z', confirmed: true });
    await w.updateVisit(visit.id, { status });
    assert.equal(w.snapshot().reminders[0].status, 'cancel-pending');
    assert.equal(w.snapshot().reminders[1].status, status === 'cancelled' ? 'cancel-pending' : 'saved');
  }
});
test('duplicate reminder confirmations and edits cannot create two active alerts for the same plan', async () => {
  const w = setup(), input = { kind: 'follow-up', title: 'Fictional reminder', when: '2026-12-21T08:00:00Z', confirmed: true };
  const results = await Promise.allSettled([w.saveReminder(input), w.saveReminder({ ...input, when: '2026-12-21T09:00:00+01:00' })]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1); assert.equal(w.snapshot().reminders.length, 1);
  await w.saveReminder({ ...input, title: 'Another fictional reminder' }); const second = w.snapshot().reminders[1];
  await assert.rejects(w.updateReminder(second.id, { confirmed: true, title: input.title }), { code: 'duplicate' });
  assert.equal(w.snapshot().reminders[1].title, second.title);
  await w.updateReminder(second.id, { confirmed: true, title: input.title, cancelled: true });
  assert.equal(w.snapshot().reminders[1].status, 'cancel-pending');
});
test('stale visit or medicine forms cannot save an obsolete or unlinked reminder', async () => {
  const w = setup(); await w.createVisit({ title: 'Fictional visit' }); const visit = w.snapshot().visits[0];
  const input = { visitId: visit.id, kind: 'visit', title: 'Fictional reminder', when: '2026-12-21T08:00:00Z', confirmed: true };
  await w.updateVisit(visit.id, { status: 'completed' }); await assert.rejects(w.saveReminder(input), { code: 'invalid' });
  await w.saveReminder({ ...input, kind: 'follow-up' });
  await w.updateVisit(visit.id, { status: 'cancelled' }); await assert.rejects(w.saveReminder({ ...input, kind: 'follow-up', title: 'Another' }), { code: 'invalid' });
  await assert.rejects(w.saveReminder({ ...input, visitId: undefined, kind: 'medication' }), { code: 'invalid' });
});
