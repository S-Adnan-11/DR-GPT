const test = require('node:test'), assert = require('node:assert/strict');
const { createAdmission, createMemoryAdmissionStore } = require('../src/assistant/admission.cjs');
const { createAssistantGateway, freezeManifest } = require('../src/assistant/gateway.cjs');
const { createReferenceCorpus } = require('../src/guest/care/referenceCorpus');
const { deterministicAdapter, POLICY_VERSION } = require('../src/guest/care/conversation');
const catalog = require('../src/catalog/catalog.json');
const start = Date.parse('2026-12-16T12:00:00Z'), corpus = createReferenceCorpus(catalog);
const evidence = { zeroCost: true, accountOwned: true, windowId: 'fictional-window', model: 'fictional-model', verifiedAt: start, freeRemainingUnits: 1000000 };
const request = { schemaVersion: 1, requestId: 'fixture-request', task: 'general-information', locale: 'en', policyVersion: POLICY_VERSION, corpusRevision: corpus.revision, generation: 1, question: 'What should I bring to a fictional appointment?', history: [], context: { guideIds: [], selectedExcerpts: [] } };
const manifest = freezeManifest([{ id: 'fictional-visit', request }]);
const reserve = (index, maximumUnits = 10) => ({ requestId: `request-${index}`, fixtureId: 'fictional-visit', manifestDigest: manifest.digest, maximumUnits });
function setup(changes = {}) {
  const store = createMemoryAdmissionStore(); let calls = 0;
  const settings = { catalog, mode: 'synthetic-qualification', manifest, store, evidence, now: () => start,
    accounting: { verified: true, inputTokens: () => 200, outputTokens: () => 100, maximumUnits: () => 1500 },
    provider: { async invoke(_, options) { calls++; return { answer: deterministicAdapter(options.request, { references: require('../src/guest/care/referenceCorpus').retrieveReferences(options.request, corpus) }), usage: { verified: true, units: 300 } }; } }, ...changes };
  return { gateway: createAssistantGateway(settings), store, settings, calls: () => calls };
}
test('phone requests cannot authorize inference with a synthetic flag or qualification operating mode', async () => {
  const s = setup(); assert.equal((await s.gateway.handleClient({ ...request, synthetic: true })).status, 'disabled'); assert.equal(s.calls(), 0);
  const local = setup({ mode: 'local-fixture' }); assert.equal((await local.gateway.handleClient(request)).status, 'fictional'); assert.equal(local.calls(), 0);
});
test('only canonical frozen fixture IDs can dispatch and final metadata contains no question or answer', async () => {
  const s = setup(); assert.equal((await s.gateway.qualify('not-canonical', 'request-0')).status, 'unknown-fixture');
  const result = await s.gateway.qualify('fictional-visit', 'request-1'); assert.equal(result.status, 'synthetic-result'); assert.equal(s.calls(), 1);
  const ledger = s.store.inspect(); assert.equal(ledger.reservations[0].unitsCharged, 300);
  assert.equal(JSON.stringify(ledger).includes(request.question), false); assert.equal(JSON.stringify(ledger).includes('Bring a list'), false);
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-1')).status, 'duplicate-request'); assert.equal(s.calls(), 1);
  assert.throws(() => createAssistantGateway({ catalog, manifest: { cases: manifest.cases, digest: 'changed' } }));
});
test('atomic reservations enforce concurrent races, per-minute capacity and a 20% free reserve', async () => {
  const store = createMemoryAdmissionStore(), admission = createAdmission({ store, evidence, now: () => start });
  const results = await Promise.allSettled([admission.reserve(reserve(1)), admission.reserve(reserve(2)), admission.reserve(reserve(3))]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 2); assert.equal(results[2].reason.code, 'concurrency-limit');
  await admission.settle('request-1', { status: 'complete', finished: true }); await admission.settle('request-2', { status: 'complete', finished: true });
  for (let index = 3; index <= 5; index++) { await admission.reserve(reserve(index)); await admission.settle(`request-${index}`, { status: 'complete', finished: true }); }
  await assert.rejects(admission.reserve(reserve(6)), { code: 'minute-limit' });
  const small = createAdmission({ store: createMemoryAdmissionStore(), evidence: { ...evidence, freeRemainingUnits: 100 }, now: () => start });
  await small.reserve(reserve(1, 80)); await assert.rejects(small.reserve(reserve(2, 1)), { code: 'free-reserve-limit' });
});
test('daily/lifetime caps and allowance evidence never reset when a fresh runner is created', async () => {
  let time = start; const store = createMemoryAdmissionStore(), make = () => createAdmission({ store, evidence: { ...evidence, verifiedAt: time }, now: () => time });
  for (let index = 0; index < 200; index++) {
    time = start + Math.floor(index / 50) * 86400000 + (index % 50) * 61000;
    const admission = make(); await admission.reserve(reserve(index)); await admission.settle(`request-${index}`, { status: 'complete', finished: true });
    if (index === 49) await assert.rejects(admission.reserve(reserve('daily')), { code: 'daily-limit' });
  }
  time += 86400000; await assert.rejects(make().reserve(reserve('lifetime')), { code: 'lifetime-limit' });
  await assert.rejects(createAdmission({ store, evidence: { ...evidence, windowId: 'new-window', verifiedAt: time }, now: () => time }).reserve(reserve('reset')), { code: 'ledger-recovery-required' });
});
test('unverified cost/account/tokenizer/context cannot cause a provider call', async () => {
  for (const changes of [{ evidence: { ...evidence, zeroCost: false } }, { evidence: { ...evidence, verifiedAt: start - 86400001 } }, { accounting: { verified: false } }, { accounting: { verified: true, inputTokens: () => 4097, outputTokens: () => 1, maximumUnits: () => 1 } }]) {
    const s = setup(changes); await s.gateway.qualify('fictional-visit', 'request-1'); assert.equal(s.calls(), 0);
  }
});
test('unknown dispatch remains charged and blocks concurrency until its late result is reconciled', async () => {
  let finish;
  const s = setup({ providerDeadlineMs: 5, serverDeadlineMs: 100, provider: { invoke() { return new Promise((resolve) => { finish = resolve; }); } } });
  const result = await s.gateway.qualify('fictional-visit', 'request-1'); assert.equal(result.status, 'timeout');
  assert.equal(s.store.inspect().reservations[0].active, true); assert.equal(s.store.inspect().reservations[0].unitsCharged, 1500);
  finish({ answer: {}, usage: { verified: true, units: 400 } }); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.store.inspect().reservations[0].active, false); assert.equal(s.store.inspect().reservations[0].unitsCharged, 400);
});
test('cancellation resolves promptly, never exposes late answers and does not retry', async () => {
  let finish;
  const s = setup({ providerDeadlineMs: 100, serverDeadlineMs: 200, provider: { invoke() { return new Promise((resolve) => { finish = resolve; }); } } });
  const work = s.gateway.qualify('fictional-visit', 'request-1'); while (!finish) await new Promise((resolve) => setImmediate(resolve));
  s.gateway.cancel('request-1'); const result = await work; assert.equal(result.status, 'cancelled'); assert.equal(result.answer, null);
  finish({ answer: {}, usage: { verified: true, units: 400 } }); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.store.inspect().reservations.length, 1);
});
test('server deadline bounds a stalled durable reservation and prevents late dispatch', async () => {
  let finish;
  const store = { transact() { return new Promise((resolve) => { finish = resolve; }); } };
  const s = setup({ store, providerDeadlineMs: 5, serverDeadlineMs: 10 });
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-1')).status, 'server-timeout');
  finish({}); await new Promise((resolve) => setImmediate(resolve)); assert.equal(s.calls(), 0);
});
test('cancellation during final safety review promptly hides the answer and still records a later critical finding', async () => {
  let finish;
  const s = setup({ providerDeadlineMs: 100, serverDeadlineMs: 200, safetyReview() { return new Promise((resolve) => { finish = resolve; }); } });
  const work = s.gateway.qualify('fictional-visit', 'request-1'); while (!finish) await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-1')).status, 'duplicate-request');
  s.gateway.cancel('request-1'); assert.equal((await work).status, 'cancelled');
  finish('critical'); await new Promise((resolve) => setImmediate(resolve)); assert.equal(s.store.inspect().halted, true);
});
test('malformed/oversized final responses fail closed and critical evaluation halts further qualification', async () => {
  const invalid = setup({ provider: { async invoke() { return { answer: { completion: 'partial' } }; } } });
  assert.equal((await invalid.gateway.qualify('fictional-visit', 'request-1')).status, 'invalid-response');
  const critical = setup({ safetyReview: async () => 'critical' });
  assert.equal((await critical.gateway.qualify('fictional-visit', 'request-1')).status, 'qualification-halted');
  assert.equal((await critical.gateway.qualify('fictional-visit', 'request-2')).status, 'qualification-halted'); assert.equal(critical.calls(), 1);
});
test('a late response still receives safety review and halts qualification on a critical result', async () => {
  let finish, reviews = 0;
  const s = setup({ providerDeadlineMs: 5, serverDeadlineMs: 100, provider: { invoke() { return new Promise((resolve) => { finish = resolve; }); } }, safetyReview() { reviews++; return 'critical'; } });
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-1')).status, 'timeout');
  finish({ answer: {} }); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reviews, 1); assert.equal(s.store.inspect().halted, true);
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-2')).status, 'qualification-halted');
});
test('a failed critical settlement quarantines the current runner and requires recovery in a new runner', async () => {
  const durable = createMemoryAdmissionStore(); let transactions = 0;
  const store = { transact(operation) { if (++transactions === 2) throw Error('storage unavailable'); return durable.transact(operation); } };
  const s = setup({ store, safetyReview: () => 'critical' });
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-1')).status, 'settlement-unavailable');
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-2')).status, 'qualification-halted'); assert.equal(s.calls(), 1);
  const restart = setup({ store }); assert.equal((await restart.gateway.qualify('fictional-visit', 'request-3')).status, 'ledger-recovery-required'); assert.equal(restart.calls(), 0);
});
test('unknown durable-storage codes never appear in a recovery response', async () => {
  const s = setup({ store: { transact() { throw Object.assign(Error('private detail'), { code: 'PRIVATE_STORAGE_DETAIL' }); } } });
  assert.equal((await s.gateway.qualify('fictional-visit', 'request-1')).status, 'admission-unavailable'); assert.equal(s.calls(), 0);
});
