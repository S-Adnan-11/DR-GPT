const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { convertLibrary, prepareGuestContent, applyTopicRevisions } = require('../scripts/guest-content.cjs');
const { validateCatalog, searchGuides, selectPublicCatalog } = require('../src/catalog/catalog');
const { writePublicContent } = require('../scripts/public-content.cjs');
const { createGuestStore } = require('../src/guest/store');
const { createRouter, HOME } = require('../src/guest/router');
const base = require('../src/catalog/catalog.json');
const revisions = require('../src/catalog/topicRevisions.json');
const root = path.resolve(__dirname, '..');
const original = convertLibrary(root).map((item) => item.guide);
const prepared = prepareGuestContent(root);
const current = validateCatalog({ ...base, guides: [...base.guides, ...prepared.guides] });

test('reader revisions keep original IDs and image mappings while untouched conversion snapshots remain recoverable', () => {
  assert.deepEqual(revisions.map((revision) => revision.id), ['nutrition', 'fitness']);
  assert.equal(current.guides.length, 27);
  assert.deepEqual(JSON.parse(fs.readFileSync(prepared.dataFile, 'utf8')), prepared.guides);
  for (const before of original) {
    const after = current.guides.find((guide) => guide.id === before.id);
    if (!revisions.some((revision) => revision.id === before.id)) { assert.deepEqual(after, before); continue; }
    assert.equal(after.title, before.title); assert.equal(after.category, before.category);
    assert.deepEqual(after.topics, before.topics); assert.deepEqual(after.images, before.images);
    assert.deepEqual(after.body.filter((block) => block.type === 'image'), before.body.filter((block) => block.type === 'image'));
    assert.notDeepEqual(after.body, before.body); assert.ok(!after.legacy);
    assert.deepEqual(after.revision, { version: 1 });
    assert.equal(after.review.status, 'source-checked'); assert.equal(after.review.reviewedAt, null);
    for (const source of after.sources) { assert.ok(source.publisher); assert.equal(source.checkedAt, after.review.checkedAt); }
    assert.ok(searchGuides(current.guides.filter((guide) => !guide.legacy), after.title, before.category).includes(after));
    assert.ok(fs.existsSync(path.join(root, before.legacy.sourcePath)));
  }
  assert.deepEqual(current.guides.slice(0, base.guides.length), base.guides);
  assert.deepEqual(current.firstAid, base.firstAid); assert.deepEqual(current.facilities, base.facilities);
  assert.deepEqual(convertLibrary(root).map((item) => item.guide), original);
});

test('revision application rejects missing or duplicate IDs and changes to identity or image mappings', () => {
  for (const value of [
    [{ ...revisions[0], id: 'missing' }], [revisions[0], revisions[0]],
    [{ ...revisions[0], version: 2 }], [{ ...revisions[0], images: [] }],
    [{ ...revisions[0], category: 'Changed' }], [{ ...revisions[0], title: 'Changed' }],
  ]) assert.throws(() => applyTopicRevisions(original, value), /revision/i);
});

test('sourced topics and their assets stay out of public content until every mapped image is explicitly supplied', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'drgpt-topics-'));
  const catalog = JSON.parse(JSON.stringify(current));
  const topic = catalog.guides.find((guide) => guide.id === revisions[0].id);
  catalog.guides[0].relatedGuides.push(topic.id);
  const blocked = selectPublicCatalog(catalog);
  assert.deepEqual(blocked.guides.map((guide) => guide.id), base.guides.map((guide) => guide.id));
  assert.ok(!blocked.guides[0].relatedGuides.includes(topic.id));
  const output = path.join(directory, 'blocked');
  writePublicContent(catalog, output);
  assert.deepEqual(fs.readdirSync(output), ['catalog.json']);
  for (const revision of revisions) assert.ok(!JSON.parse(fs.readFileSync(path.join(output, 'catalog.json'))).guides.some((guide) => guide.id === revision.id));
  const partial = { [topic.images[0]]: path.join(root, 'assets/LibraryPhotos/nutrition2.jpeg') };
  assert.ok(!writePublicContent(catalog, path.join(directory, 'partial'), partial).guides.some((guide) => guide.id === topic.id));
  // Synthetic clearance exercises the export contract; it grants no asset rights.
  const imageFiles = { ...partial, [topic.images[1]]: path.join(root, 'assets/LibraryPhotos/nutrition1.jpg') };
  const allowed = writePublicContent(catalog, path.join(directory, 'explicit'), imageFiles);
  assert.ok(allowed.guides.some((guide) => guide.id === topic.id));
  assert.ok(allowed.guides[0].relatedGuides.includes(topic.id));
  assert.equal(fs.readdirSync(path.join(directory, 'explicit/images')).length, topic.images.length);
  assert.deepEqual(allowed.firstAid, []); assert.deepEqual(allowed.facilities, []);
});

test('earlier saves reopen revised IDs and preserve checklist, facility, question and unavailable-item state', async () => {
  const seed = { version: 1, guides: ['nutrition', 'fitness', 'prepare-visit', 'sleep-health', 'retired-guide'],
    facilities: ['fixture-harbour-clinic-a', 'fixture-harbour-clinic-b'], checklist: ['question-0', 'question-2'], visitQuestions: ['prepare-appointment'] };
  let raw = JSON.stringify(seed), writes = 0;
  const options = { catalog: current, assertEnabled() {}, storage: { async getItem() { return raw; }, async setItem(key, value) { writes++; raw = value; } } };
  const saved = await createGuestStore(options).load();
  assert.deepEqual(saved.guides, seed.guides.filter((id) => id !== 'retired-guide'));
  assert.deepEqual(saved.unavailableGuides, ['retired-guide']);
  assert.equal(writes, 0); assert.deepEqual(JSON.parse(raw), seed);
  const router = createRouter(current), parent = router.navigate([HOME], { name: 'saved' });
  for (const revision of revisions) {
    const history = router.navigate(parent, { name: 'guide', id: revision.id });
    assert.equal(history.at(-1).id, revision.id); assert.equal(router.activeTab(history.at(-1), history), 'saved');
    assert.deepEqual(router.back(history), parent);
    await createGuestStore(options).toggle('guides', revision.id);
    await createGuestStore(options).toggle('guides', revision.id);
  }
  const after = JSON.parse(raw);
  assert.deepEqual(new Set(after.guides), new Set(seed.guides));
  for (const key of ['facilities', 'checklist', 'visitQuestions']) assert.deepEqual(after[key], seed[key]);
});
