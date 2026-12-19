const test = require('node:test'), assert = require('node:assert/strict');
const { createDocumentImportAdapter } = require('../src/platform/documentImportAdapter');
const file = { type: 'application/pdf', size: 200, uri: 'content://fictional/document' };
function setup(changes = {}) {
  const events = [], native = {
    capabilities: () => ({ apiVersion: 1, offlineOCR: false, isolatedPDF: true }),
    begin: () => true,
    async openAsync(id, uri, type) { events.push('open'); return { id, type }; },
    async inspectAsync() { return { type: file.type, pages: 2, encrypted: false }; },
    async renderAsync(id) { return { id, pageId: 'page-1', width: 100, height: 100 }; },
    async recognizeAsync() { events.push('ocr'); return 'Fictional 4.5 units'; },
    async closePageAsync() { events.push('close'); }, async removeAsync() { events.push('remove'); }, cancel() { events.push('cancel'); }, ...changes,
  };
  return { events, native, platform: createDocumentImportAdapter(native, { id: () => 'document-1' }) };
}
test('absent native module stays unavailable and the compiled unqualified OCR gate cannot be bypassed', async () => {
  const unavailable = createDocumentImportAdapter(null); assert.deepEqual(unavailable.capabilities, { offlineOCR: false, isolatedPDF: false }); await assert.rejects(unavailable.open(file));
  const s = setup(), handle = await s.platform.open(file), page = await s.platform.render(handle, 0, { isolated: true });
  assert.equal(s.platform.capabilities.offlineOCR, false); await assert.rejects(s.platform.recognize(page, { bundledModel: true })); assert.equal(s.events.includes('ocr'), false);
});
test('file/schema/page bounds reject unsupported input before native dispatch', async () => {
  const s = setup();
  for (const value of [{ ...file, uri: 'https://example.invalid/a.pdf' }, { ...file, size: 11 * 1024 * 1024 }, { ...file, type: 'text/html' }]) await assert.rejects(s.platform.open(value));
  assert.deepEqual(s.events, []); const handle = await s.platform.open(file);
  await assert.rejects(s.platform.render(handle, 10, { isolated: true })); await assert.rejects(s.platform.render(handle, 0, { isolated: false }));
  await assert.rejects(s.platform.inspect({ id: handle.id }));
});
test('owned pages close and source handles remove without retaining file paths', async () => {
  const s = setup(), handle = await s.platform.open(file); assert.deepEqual(Object.keys(handle), ['id']);
  assert.equal((await s.platform.inspect(handle)).pages, 2);
  const page = await s.platform.render(handle, 0, { isolated: true }); await s.platform.closePage(page); await s.platform.remove(handle);
  assert.deepEqual(s.events, ['open', 'close', 'cancel', 'remove']); await assert.rejects(s.platform.inspect(handle));
});
test('cancellation during open discards late results and removes the bounded native session', async () => {
  let finish; const s = setup({ openAsync() { return new Promise((resolve) => { finish = resolve; }); } });
  const controller = new AbortController(), work = s.platform.open(file, { signal: controller.signal });
  controller.abort(); finish({ id: 'document-1', type: file.type }); await assert.rejects(work, { code: 'cancelled' });
  assert.ok(s.events.includes('cancel')); assert.equal(s.events.at(-1), 'remove');
});
test('forged native dimensions and altered MIME metadata fail closed', async () => {
  const s = setup({ renderAsync: async (id) => ({ id, pageId: 'p', width: 4000, height: 4000 }), inspectAsync: async () => ({ type: 'text/html', pages: 1, encrypted: false }) });
  const handle = await s.platform.open(file); await assert.rejects(s.platform.inspect(handle)); await assert.rejects(s.platform.render(handle, 0, { isolated: true }));
});
test('inspection cannot change a selected PDF into another supported MIME type', async () => {
  const s = setup({ inspectAsync: async () => ({ type: 'image/png', pages: 1, encrypted: false }) });
  const handle = await s.platform.open(file);
  await assert.rejects(s.platform.inspect(handle), /type or page count/);
});
