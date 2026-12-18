const test = require('node:test'), assert = require('node:assert/strict');
const { HOME, createRouter } = require('../src/guest/router');
const catalog = require('../src/catalog/catalog.json');

test('Ask source reading returns to the same conversation origin', () => {
  const router = createRouter(catalog);
  const ask = router.navigate([HOME], { name: 'ask' });
  const source = router.navigate(ask, { name: 'guide', id: 'prepare-visit' });
  assert.equal(router.activeTab(source.at(-1), source), 'ask');
  assert.deepEqual(router.back(source), ask);
  const review = router.navigate(ask, { name: 'documentReview' });
  assert.deepEqual(router.back(review), ask);
  assert.equal(router.activeTab(review.at(-1), review), 'ask');
});
test('asking about a guide preserves its exact Learn or Saved origin while the Ask tab resets normally', () => {
  const router = createRouter(catalog);
  for (const origin of ['learn', 'saved']) {
    const library = router.navigate([HOME], { name: origin });
    const guide = router.navigate(library, { name: 'guide', id: 'prepare-visit' });
    const contextual = router.navigate(guide, { name: 'ask' }, { preserveOrigin: true });
    assert.deepEqual(router.back(contextual), guide);
    assert.equal(router.activeTab(contextual.at(-1), contextual), 'ask');
    assert.equal(router.activeTab(guide.at(-1), guide), origin);
    assert.deepEqual(router.navigate(guide, { name: 'ask' }), [HOME, { name: 'ask' }]);
  }
});

test('local plan routes retain exact record identities and safe fallback navigation', () => {
  const router = createRouter(catalog), root = router.navigate([HOME], { name: 'myCare' });
  const thread = router.navigate(root, { name: 'thread', id: 'thread-local_1' });
  const visit = router.navigate(thread, { name: 'visit', id: 'visit-local_2' });
  assert.equal(router.activeTab(visit.at(-1), visit), 'myCare');
  assert.deepEqual(router.back(visit), thread);
  for (const id of ['../other', 'invalid record', '<script>', 'x'.repeat(101)]) {
    assert.equal(router.navigate(visit, { name: 'thread', id }), visit);
    assert.equal(router.navigate(visit, { name: 'planVisit', id }), visit);
  }
  assert.equal(router.navigate(visit, { name: 'profile' }), visit);
  assert.deepEqual(router.navigate(visit, HOME), [HOME]);
});

test('facility-to-visit planning preserves branch detail and the previous discovery filters', () => {
  const router = createRouter(catalog), care = router.navigate([HOME], { name: 'care' });
  const branch = router.navigate(care, { name: 'facility', id: 'fixture-harbour-clinic-b' });
  const plan = router.navigate(branch, { name: 'planVisit', id: 'fixture-harbour-clinic-b' });
  assert.equal(plan.at(-1).id, 'fixture-harbour-clinic-b');
  assert.deepEqual(router.back(plan), branch);
  assert.deepEqual(router.back(router.back(plan)), care);
});
test('medicine report entry, correction and detail preserve their care origin and require a safe record ID', () => {
  const router = createRouter(catalog), care = router.navigate([HOME], { name: 'myCare' });
  const medicine = router.navigate(care, { name: 'medication', id: 'medication-original' });
  for (const [name, id] of [['medicationReportForm', 'medication-original'], ['medicationReport', 'medication-report-1'], ['editMedicationReport', 'medication-report-1']]) {
    const history = router.navigate(medicine, { name, id });
    assert.deepEqual(history.at(-1), { name, id }); assert.equal(router.activeTab(history.at(-1), history), 'myCare');
    assert.deepEqual(router.back(history), medicine);
    for (const invalid of [undefined, '../medicine', 'bad record', '<script>', 'x'.repeat(101)]) assert.equal(router.navigate(medicine, { name, id: invalid }), medicine);
  }
});
