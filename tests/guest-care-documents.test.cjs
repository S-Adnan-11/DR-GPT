const test = require('node:test'), assert = require('node:assert/strict');
const { createDocumentReview } = require('../src/guest/care/documents');
const { selectedVisitBrief, briefText, createBriefExporter } = require('../src/guest/care/brief');
const file = { type: 'application/pdf', size: 300, uri: 'file:///private/fictional.pdf' };
function platform(overrides = {}) {
  const events = [];
  return { events, capabilities: { offlineOCR: true, isolatedPDF: true },
    async open() { events.push('open'); return {}; }, async inspect() { return { type: 'application/pdf', pages: 2 }; },
    async render(_, page) { events.push(`render${page}`); return { width: 100, height: 100 }; },
    async recognize() { events.push('ocr'); return 'Fictional 4.5 mmol/L'; }, async closePage() { events.push('close'); }, async remove() { events.push('remove'); }, ...overrides };
}
test('reviewed text and identifiers need explicit selection; edits invalidate the previous excerpt', () => {
  const review = createDocumentReview({ id: () => 'excerpt-1' });
  review.setText('Patient: Fictional. Result <4.5 mmol/L (printed range 2–5).');
  assert.equal(review.state().checks.length, 2); assert.throws(() => review.excerpt());
  assert.throws(() => review.confirm('5 mg invented'));
  review.confirm('Result <4.5 mmol/L'); assert.equal(review.excerpt().text, 'Result <4.5 mmol/L');
  review.setText('Edited fictional result'); assert.throws(() => review.excerpt());
});
test('bounded PDF extraction is sequential, closes every page and removes its private source', async () => {
  const p = platform(), review = createDocumentReview({ platform: p }); await review.importFile(file);
  assert.equal(review.state().status, 'review'); assert.equal(review.state().reviewed, false);
  assert.deepEqual(p.events, ['open', 'render0', 'ocr', 'close', 'render1', 'ocr', 'close', 'remove']);
  assert.equal(review.state().originalRetained, false);
});
test('unsupported inputs and absent offline/isolation capabilities never open a file', async () => {
  const p = platform(), review = createDocumentReview({ platform: p });
  for (const input of [{ ...file, size: 11 * 1024 * 1024 }, { ...file, uri: 'https://example.invalid/report.pdf' }, { ...file, type: 'text/html' }]) { await review.importFile(input); assert.equal(review.state().status, 'error'); }
  assert.deepEqual(p.events, []);
  const unavailable = createDocumentReview({ platform: platform({ capabilities: {} }) }); await unavailable.importFile(file); assert.equal(unavailable.state().status, 'unavailable');
});
test('malformed, encrypted, excessive and failed pages clean sources without exposing unreviewed output', async () => {
  for (const info of [{ type: 'application/pdf', pages: 11 }, { type: 'application/pdf', pages: 2, encrypted: true }, { type: 'image/png', pages: 1 }]) {
    const p = platform({ async inspect() { return info; } }), review = createDocumentReview({ platform: p }); await review.importFile(file);
    assert.equal(review.state().status, 'error'); assert.deepEqual(p.events, ['open', 'remove']);
  }
  const p = platform({ async recognize() { throw Object.assign(Error('private parser detail'), { code: 'E_PARSE' }); } }), review = createDocumentReview({ platform: p }); await review.importFile(file);
  assert.equal(review.state().error.includes('private parser detail'), false); assert.deepEqual(p.events, ['open', 'render0', 'close', 'remove']);
});
test('cancellation discards a late extraction and still cleans the source', async () => {
  let finish; const p = platform({ async recognize() { return new Promise((resolve) => { finish = resolve; }); } });
  const review = createDocumentReview({ platform: p }); const work = review.importFile(file);
  while (!finish) await new Promise((resolve) => setImmediate(resolve)); review.cancel(); finish('Late fictional result'); await work;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(review.state().status, 'cancelled'); assert.equal(review.state().text, ''); assert.equal(p.events.at(-1), 'remove');
});
test('a stalled extraction has a deadline and cancellation releases its caller before a late adapter finishes', async () => {
  let finish;
  const p = platform({ async recognize() { return new Promise((resolve) => { finish = resolve; }); } });
  const review = createDocumentReview({ platform: p, maximumMs: 10 });
  await review.importFile(file); assert.equal(review.state().status, 'error'); assert.match(review.state().error, /too long/);
  finish('Late fictional result'); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(review.state().status, 'error'); assert.equal(p.events.at(-1), 'remove');
});
test('cancellation from the extracting event returns immediately without starting a file import', async () => {
  const p = platform({ async open() { p.events.push('open'); return new Promise(() => {}); } });
  const review = createDocumentReview({ platform: p, maximumMs: 10 });
  review.subscribe((state) => { if (state.status === 'extracting') review.cancel(); });
  await review.importFile(file); assert.equal(review.state().status, 'cancelled'); assert.deepEqual(p.events, []);
});
test('cancellation during file open cleans the late handle without inspecting or rendering it', async () => {
  let finish;
  const p = platform({ async open() { p.events.push('open'); return new Promise((resolve) => { finish = resolve; }); }, async inspect() { p.events.push('inspect'); return { type: 'application/pdf', pages: 1 }; } });
  const review = createDocumentReview({ platform: p }); const work = review.importFile(file);
  review.cancel(); await work; finish({}); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(review.state().status, 'cancelled'); assert.deepEqual(p.events, ['open', 'remove']);
});
test('cancellation or replacement during rendering closes the late page without dispatching OCR', async () => {
  for (const action of ['cancel', 'replace']) {
    let finishRender, started;
    const rendering = new Promise((resolve) => { started = resolve; });
    const p = platform({ async render(_, page) {
      p.events.push(`render${page}`);
      return new Promise((resolve) => { finishRender = resolve; started(); });
    } });
    const review = createDocumentReview({ platform: p }), work = review.importFile(file);
    await rendering;
    if (action === 'cancel') review.cancel();
    else review.setText('New fictional text chosen instead.');
    await work;
    finishRender({ width: 100, height: 100 }); await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(p.events, ['open', 'render0', 'close', 'remove']);
    assert.equal(review.state().status, action === 'cancel' ? 'cancelled' : 'review');
    assert.equal(review.state().text, action === 'cancel' ? '' : 'New fictional text chosen instead.');
  }
});
test('prototype-named and null adapter errors produce fixed recovery text', async () => {
  for (const error of [Object.assign(Error('private detail'), { code: '__proto__' }), Object.assign(Error('private detail'), { code: 'toString' }), null]) {
    const review = createDocumentReview({ platform: platform({ async inspect() { throw error; } }) });
    await review.importFile(file); assert.equal(review.state().status, 'error');
    assert.equal(review.state().error, 'This document could not be read. Try a clearer page or paste the text.');
  }
});
test('brief uses only selected linked records and sharing requires preview confirmation with cleanup', async () => {
  const state = { visits: [{ id: 'v', threadId: 't', title: 'Fictional visit', when: null, timeZone: 'Africa/Lagos' }], questions: [{ id: 'q', threadId: 't', visitId: 'v', text: '<script>fictional</script>', origin: 'user' }, { id: 'other', threadId: 'other', text: 'Different thread' }], notes: [], documents: [] };
  assert.throws(() => selectedVisitBrief(state, 'v', { questionIds: ['other'] }));
  const brief = selectedVisitBrief(state, 'v', { questionIds: ['q'] }); assert.ok(briefText(brief).includes('<script>fictional</script>'));
  const events = [], exporter = createBriefExporter({ platform: { capabilities: { privateTextShare: true }, async createPrivateTextFile(text) { events.push(text); return 'private-temp'; }, async shareFile() { throw Error('cancelled'); }, async remove(file) { events.push(file); } } });
  await assert.rejects(exporter.share(brief)); assert.equal(events.length, 0);
  await assert.rejects(exporter.share(brief, { confirmed: true })); assert.equal(events.at(-1), 'private-temp');
});
