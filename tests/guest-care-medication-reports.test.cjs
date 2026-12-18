const test = require('node:test'), assert = require('node:assert/strict');
const { createWorkspace, emptyWorkspace, validateWorkspace } = require('../src/guest/care/workspace');
function setup(initial = null) {
  let state = initial, serial = 0;
  const adapter = { syntheticOnly: true, persistence: 'browser-fictional', async read() { return structuredClone(state); }, async write(value) { state = structuredClone(value); } };
  const workspace = createWorkspace({ adapter, id: (kind) => `${kind}-${++serial}`, now: () => '2026-12-18T12:00:00Z' });
  return { workspace, adapter, stored: () => state };
}
const input = (medicationId, event = 'taken') => ({ medicationId, event, occurredAt: '2026-12-18T09:00:00+01:00', confirmed: true });
test('earlier schema-one input opens with an empty report collection without rewriting its bytes', async () => {
  const previous = emptyWorkspace(); delete previous.medicationReports;
  const s = setup(previous); assert.deepEqual((await s.workspace.load()).medicationReports, []);
  assert.equal(Object.hasOwn(s.stored(), 'medicationReports'), false);
  await s.workspace.saveMedication({ name: 'Fictional medicine', confirmed: true });
  assert.deepEqual(s.stored().medicationReports, []);
});
test('only explicit confirmed user reports create taken/skipped records, independent of reminder state', async () => {
  const { workspace: w, adapter } = setup(); await w.saveMedication({ name: 'Fictional medicine', confirmed: true });
  const medicationId = w.snapshot().medications[0].id;
  await w.saveReminder({ kind: 'medication', medicationId, title: 'Fictional reminder', when: '2026-12-20T08:00:00Z', confirmed: true });
  const reminder = w.snapshot().reminders[0];
  await w.reminderStorage.update(reminder.id, { status: 'scheduled', platformId: `drgpt:${reminder.id}` }, { expectedRevision: reminder.revision });
  assert.equal(w.snapshot().medicationReports.length, 0);
  await w.reportMedication(input(medicationId));
  const saved = w.snapshot().medicationReports[0]; assert.equal(saved.source, 'user'); assert.equal(saved.confirmed, true);
  assert.equal(saved.occurredAt, '2026-12-18T08:00:00.000Z'); assert.equal('clinicallyVerified' in saved, false);
  assert.equal(w.snapshot().reminders[0].status, 'scheduled');
  assert.deepEqual((await createWorkspace({ adapter }).load()).medicationReports[0], saved);
  for (const patch of [{ confirmed: false }, { source: 'notification' }, { dose: 'extra' }, { event: 'delivered' }, { occurredAt: '2026-12-19T08:00:00Z' }]) {
    await assert.rejects(w.reportMedication({ ...input(medicationId), ...patch }));
  }
  assert.equal(w.snapshot().medicationReports.length, 1);
});
test('duplicate or contradictory reports require explicit correction and retain the original record identity', async () => {
  const { workspace: w } = setup(); await w.saveMedication({ name: 'Fictional medicine', confirmed: true }); const medicationId = w.snapshot().medications[0].id;
  const results = await Promise.allSettled([w.reportMedication(input(medicationId)), w.reportMedication(input(medicationId, 'skipped'))]);
  assert.equal(results.filter((value) => value.status === 'fulfilled').length, 1);
  const original = w.snapshot().medicationReports[0];
  await w.updateMedicationReport(original.id, input(medicationId, 'skipped'));
  const corrected = w.snapshot().medicationReports[0]; assert.equal(corrected.id, original.id); assert.equal(corrected.createdAt, original.createdAt); assert.equal(corrected.event, 'skipped');
  await assert.rejects(w.updateMedicationReport(original.id, { ...input(medicationId), medicationId: 'missing' }));
  await w.deleteRecord('medicationReports', original.id); assert.equal(w.snapshot().medicationReports.length, 0);
});
test('reports follow local record unlinking and are removed with their medicine or all care records', async () => {
  const { workspace: w } = setup(); await w.createThread({ title: 'Fictional plan' }); const threadId = w.snapshot().threads[0].id;
  await w.createVisit({ threadId, title: 'Fictional visit' }); const visitId = w.snapshot().visits[0].id;
  await w.saveMedication({ threadId, visitId, name: 'Fictional medicine', confirmed: true }); const medicationId = w.snapshot().medications[0].id;
  await w.reportMedication(input(medicationId));
  await w.deleteRecord('threads', threadId); assert.equal(w.snapshot().medicationReports[0].threadId, null);
  await w.deleteRecord('visits', visitId); assert.equal(w.snapshot().medicationReports[0].visitId, null);
  await w.deleteRecord('medications', medicationId); assert.equal(w.snapshot().medicationReports.length, 0);
  await w.saveMedication({ name: 'Another fictional medicine', confirmed: true }); await w.reportMedication(input(w.snapshot().medications[0].id));
  await w.clear(); assert.equal(w.snapshot().medicationReports.length, 0);
});
test('forged report source and dangling ownership fail closed without replacing stored input', async () => {
  const { workspace: w, adapter } = setup(); await w.saveMedication({ name: 'Fictional medicine', confirmed: true }); await w.reportMedication(input(w.snapshot().medications[0].id));
  const valid = await adapter.read();
  for (const patch of [{ source: 'assistant' }, { confirmed: false }, { medicationId: 'missing' }, { event: 'delivered' }]) {
    const corrupt = structuredClone(valid); Object.assign(corrupt.medicationReports[0], patch);
    assert.throws(() => validateWorkspace(corrupt)); await adapter.write(corrupt);
    const reopened = createWorkspace({ adapter }); assert.equal((await reopened.load()).status, 'unreadable');
    await assert.rejects(reopened.saveMedication({ name: 'Replacement', confirmed: true })); assert.deepEqual(await adapter.read(), corrupt);
  }
});
