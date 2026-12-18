const test = require('node:test'), assert = require('node:assert/strict');
const { createWorkspace, emptyWorkspace } = require('../src/guest/care/workspace');
function setup(initial = null) {
  let value = initial, serial = 0, reject = false;
  const adapter = { syntheticOnly: true, persistence: 'browser-fictional', async read() { return value; }, async write(next) { if (reject) throw Error('full'); value = structuredClone(next); } };
  const workspace = createWorkspace({ adapter, id: (kind) => `${kind}-${++serial}`, now: () => '2026-12-16T12:00:00Z' });
  return { workspace, adapter, stored: () => value, reject: () => { reject = true; } };
}
test('confirmed question connects a thread and visit, and reopens without saving any conversation', async () => {
  const { workspace: w, adapter } = setup();
  await w.load(); await w.createThread({ title: 'Fictional follow-up' });
  const threadId = w.snapshot().threads[0].id;
  await w.createVisit({ threadId, title: 'Fictional visit', when: '2026-12-20T09:00:00+01:00', timeZone: 'Africa/Lagos' });
  const visitId = w.snapshot().visits[0].id;
  await w.addQuestion({ threadId, visitId, text: 'What should I ask about this test?', origin: 'fictional-assistant' });
  const reopen = createWorkspace({ adapter }); const state = await reopen.load();
  assert.equal(state.questions[0].visitId, visitId); assert.equal(state.visits[0].when, '2026-12-20T08:00:00.000Z');
  assert.equal(state.visits[0].bookingConfirmed, false); assert.equal(state.visits[0].timeZone, 'Africa/Lagos');
  assert.equal('messages' in state, false); assert.equal('conversation' in state, false);
});
test('serialized writes preserve concurrent changes and failed write never replaces committed state', async () => {
  const s = setup(), w = s.workspace;
  await Promise.all([w.createThread({ title: 'One' }), w.createThread({ title: 'Two' })]);
  assert.equal(w.snapshot().threads.length, 2); assert.equal(w.snapshot().revision, 2);
  s.reject(); await assert.rejects(w.createThread({ title: 'Lost write' }), { code: 'write-failed' });
  assert.equal(w.snapshot().threads.length, 2); assert.equal(s.stored().threads.length, 2);
});
test('corrupt or incompatible storage stays intact and cannot be overwritten by a new save', async () => {
  for (const initial of [{ schemaVersion: 999 }, { ...emptyWorkspace(), mode: 'personal' }, { ...emptyWorkspace(), questions: [{ id: 'q', createdAt: '2026-12-16', threadId: 'missing', text: 'Fictional?', checked: false }] }]) {
    const s = setup(initial); await s.workspace.load(); assert.equal(s.workspace.snapshot().status, 'unreadable');
    await assert.rejects(s.workspace.createThread({ title: 'Replacement' })); assert.deepEqual(s.stored(), initial);
  }
});
test('visit ownership, exact instants, duplicate plans and proposal confirmation are enforced', async () => {
  const { workspace: w } = setup(); await w.createThread({ title: 'One' }); await w.createThread({ title: 'Two' });
  const [a, b] = w.snapshot().threads;
  await w.createVisit({ threadId: a.id, title: 'Visit' }); const visit = w.snapshot().visits[0];
  await assert.rejects(w.createVisit({ threadId: a.id, title: 'Visit' }), { code: 'duplicate' });
  await assert.rejects(w.addQuestion({ threadId: b.id, visitId: visit.id, text: 'Wrong thread?' }), { code: 'invalid' });
  await assert.rejects(w.updateVisit(visit.id, { when: '2026-12-20T10:00:00' }), { code: 'invalid' });
  await assert.rejects(w.updateVisit(visit.id, { timeZone: 'Nowhere/Missing' }), { code: 'invalid' });
  await assert.rejects(w.saveDocument({ threadId: a.id, title: 'Report', text: 'Fictional result' }), { code: 'review-required' });
  await assert.rejects(w.saveMedication({ name: 'Fictional medicine' }), { code: 'confirmation-required' });
  await assert.rejects(w.saveReminder({ title: 'Follow up', when: '2026-12-20T08:00:00Z' }), { code: 'confirmation-required' });
});
test('deleting a thread unlinks records; deleting a visit preserves questions and cancels its reminder', async () => {
  const { workspace: w } = setup(); await w.createThread({ title: 'Plan' }); const threadId = w.snapshot().threads[0].id;
  await w.createVisit({ threadId, title: 'Visit' }); const visitId = w.snapshot().visits[0].id;
  await w.addQuestion({ threadId, visitId, text: 'Fictional question?' });
  await w.saveReminder({ threadId, visitId, kind: 'visit', title: 'Visit', when: '2026-12-20T08:00:00Z', confirmed: true });
  await w.deleteRecord('threads', threadId); assert.equal(w.snapshot().questions.length, 1); assert.equal(w.snapshot().questions[0].threadId, null);
  await w.deleteRecord('visits', visitId); assert.equal(w.snapshot().questions[0].visitId, null); assert.equal(w.snapshot().reminders[0].status, 'cancel-pending');
});
test('all visit creation and editing paths reject duplicate planned identities', async () => {
  const { workspace: w } = setup(); await w.createThread({ title: 'Plan' }); const threadId = w.snapshot().threads[0].id;
  await w.createVisit({ threadId, title: 'One' }); await w.createVisit({ threadId, title: 'Two' });
  await assert.rejects(w.updateVisit(w.snapshot().visits[1].id, { title: 'One' }), { code: 'duplicate' });
  await assert.rejects(w.confirmQuestion({ threadId, newVisitTitle: 'One', text: 'Fictional?' }), { code: 'duplicate' });
  assert.equal(w.snapshot().visits.length, 2); assert.equal(w.snapshot().questions.length, 0);
  await assert.rejects(w.updateVisit(w.snapshot().visits[0].id, { when: '2026-02-31T09:00:00Z' }), { code: 'invalid' });
});
test('past reminders are expired and saving never claims OS scheduling or medicine adherence', async () => {
  const { workspace: w } = setup();
  await w.saveReminder({ kind: 'follow-up', title: 'Fictional follow-up', when: '2026-12-01T10:00:00Z', confirmed: true });
  assert.equal(w.snapshot().reminders[0].status, 'expired'); assert.equal(w.snapshot().reminders[0].platformId, null);
  assert.equal(w.snapshot().reminders[0].notificationContent, 'generic'); assert.equal('taken' in w.snapshot().reminders[0], false);
});
test('one question confirmation saves new thread and visit atomically with failure recovery', async () => {
  const s = setup(), w = s.workspace;
  await assert.rejects(w.confirmQuestion({ newThreadTitle: 'Plan', newVisitTitle: 'Visit', text: '' }), { code: 'invalid' });
  assert.equal(w.snapshot().threads.length, 0); assert.equal(w.snapshot().visits.length, 0);
  await w.confirmQuestion({ newThreadTitle: 'Plan', newVisitTitle: 'Visit', text: 'Fictional question?', origin: 'fictional-assistant' });
  assert.equal(w.snapshot().threads.length, 1); assert.equal(w.snapshot().questions.length, 1);
  assert.equal(w.snapshot().questions[0].visitId, w.snapshot().visits[0].id);
  s.reject(); await assert.rejects(w.confirmQuestion({ newThreadTitle: 'Other', text: 'Another fictional question?' }));
  assert.equal(w.snapshot().threads.length, 1);
});
test('legacy import retains saved and retired IDs, checklist meaning and input until verified readback', async () => {
  const { workspace: w, adapter } = setup();
  const legacy = { version: 1, guides: ['prepare-visit', 'retired-guide'], facilities: ['retired-branch'], checklist: ['question-1'], visitQuestions: ['ask-about-test', 'retired-question'] };
  const retained = structuredClone(legacy); await w.importLegacy(legacy); assert.deepEqual(legacy, retained);
  const reopened = await createWorkspace({ adapter }).load(); assert.deepEqual(reopened.legacy, retained);
  assert.deepEqual(reopened.questions.filter((q) => q.legacyQuestionId).map((q) => [q.legacyQuestionId, q.checked]), [['question-0', false], ['question-1', true], ['question-2', false]]);
  assert.equal(reopened.questions.find((q) => q.legacyVisitQuestionId === 'ask-about-test').guideId, 'test-questions');
  await assert.rejects(w.importLegacy(legacy), { code: 'already-imported' });
});
test('new visit and thread confirmation is atomic and persisted flags cannot invent verified care', async () => {
  const { workspace: w, adapter } = setup();
  await assert.rejects(w.confirmVisit({ newThreadTitle: 'Plan', title: '', timeZone: 'Africa/Lagos' }));
  assert.equal(w.snapshot().threads.length, 0);
  await w.confirmVisit({ newThreadTitle: 'Plan', title: 'Fictional visit', timeZone: 'Africa/Lagos' });
  assert.equal(w.snapshot().visits[0].threadId, w.snapshot().threads[0].id);
  const corrupt = await adapter.read(); corrupt.visits[0].bookingConfirmed = true;
  await adapter.write(corrupt); const reopened = createWorkspace({ adapter });
  assert.equal((await reopened.load()).status, 'unreadable');
  await assert.rejects(reopened.createThread({ title: 'Overwrite' })); assert.equal((await adapter.read()).visits[0].bookingConfirmed, true);
});
test('reminder persistence compares revisions so an old scheduler cannot reverse a confirmed cancellation', async () => {
  const { workspace: w } = setup(); await w.saveReminder({ kind: 'follow-up', title: 'Fictional follow-up', when: '2026-12-20T08:00:00Z', confirmed: true });
  const original = w.snapshot().reminders[0]; await w.updateReminder(original.id, { confirmed: true, cancelled: true });
  assert.equal(await w.reminderStorage.update(original.id, { status: 'scheduled', platformId: `drgpt:${original.id}` }, { expectedRevision: original.revision }), false);
  assert.equal(w.snapshot().reminders[0].status, 'cancel-pending');
  assert.equal(await w.reminderStorage.update(original.id, { status: 'cancelled', platformId: null }, { expectedRevision: w.snapshot().reminders[0].revision }), true);
  assert.equal(w.snapshot().reminders[0].status, 'cancelled');
});
test('unavailable workspace storage cannot supply cached reminder records to a scheduler', async () => {
  const { workspace: w, adapter } = setup();
  await w.saveReminder({ kind: 'follow-up', title: 'Fictional follow-up', when: '2026-12-20T08:00:00Z', confirmed: true });
  const reminder = w.snapshot().reminders[0]; adapter.read = async () => { throw Error('locked'); }; adapter.write = async () => { throw Error('locked'); };
  await assert.rejects(w.createThread({ title: 'Unconfirmed' }));
  await assert.rejects(w.reminderStorage.list(), { code: 'unavailable' });
  await assert.rejects(w.reminderStorage.get(reminder.id), { code: 'unavailable' });
});
