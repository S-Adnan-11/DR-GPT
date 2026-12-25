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

test('thread Ask, document review and question confirmation retain their exact temporary scope and origin', () => {
  const router = createRouter(catalog), thread = router.navigate([HOME, { name: 'myCare' }], { name: 'thread', id: 'thread-a' });
  const ask = router.navigate(thread, { name: 'ask', id: 'thread-a' });
  assert.deepEqual(router.back(ask), thread);
  assert.deepEqual(ask.at(-1), { name: 'ask', id: 'thread-a' });
  for (const name of ['documentReview', 'keepQuestion']) {
    const detail = router.navigate(ask, { name, id: 'thread-a' });
    assert.deepEqual(detail.at(-1), { name, id: 'thread-a' });
    assert.deepEqual(router.back(detail), ask);
    assert.deepEqual(router.navigate(detail, { name: 'ask', id: 'thread-a' }), ask);
  }
  const source = router.navigate(ask, { name: 'guide', id: 'prepare-visit' });
  const contextual = router.navigate(source, { name: 'ask', id: 'thread-a' }, { preserveOrigin: true });
  assert.deepEqual(router.back(contextual), source);
  assert.equal(router.activeTab(source.at(-1), source), 'ask');
  assert.deepEqual(router.navigate(source, { name: 'ask' }), [HOME, { name: 'ask' }]);
  for (const name of ['ask', 'documentReview', 'keepQuestion']) for (const id of ['../other', 'bad scope', 'x'.repeat(101)]) assert.equal(router.navigate(ask, { name, id }), ask);
});

test('removing a thread prunes its temporary Ask and descendant reading routes without touching another origin', () => {
  const router = createRouter(catalog), root = [HOME, { name: 'myCare' }];
  const thread = router.navigate(root, { name: 'thread', id: 'a' });
  const ask = router.navigate(thread, { name: 'ask', id: 'a' });
  const source = router.navigate(ask, { name: 'guide', id: 'prepare-visit' });
  assert.equal(router.retainThreads(source, ['a', 'b']), source);
  assert.deepEqual(router.retainThreads(source, ['b']), root);
  const general = router.navigate([HOME], { name: 'ask' });
  assert.equal(router.retainThreads(general, []), general);
  const direct = [HOME, { name: 'ask', id: 'a' }, { name: 'documentReview', id: 'a' }];
  assert.deepEqual(router.retainThreads(direct, []), [HOME]);
});
