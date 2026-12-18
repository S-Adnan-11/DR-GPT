const visitCatalog = require('../../catalog/catalog.json');
const topicRevisions = require('../../catalog/topicRevisions.json');

const POLICY_VERSION = 'care-conversation-1';
const CORPUS_REVISION = 'care-education-1:sha256:a2730d2fdf7e17ba0460db4389d58ebbb66fe53734e516249bae63db65d6591b';
// Text admission is separate from image clearance and public bundle selection.
// These source-checked revisions support local fictional examples only.
const admitted = [...visitCatalog.guides, ...topicRevisions];
const clone = (value) => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const projection = ({ id, title, summary, body, sources, review, version, revision }) => ({ id,
  ...(title ? { title } : {}), summary, body, sources, review, ...(version || revision?.version ? { version: version || revision.version } : {}) });
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function createReferenceCorpus(catalog = visitCatalog) {
  const guides = [], passages = [], sources = [];
  for (const canonical of admitted) {
    let guide;
    try {
      const candidates = catalog?.guides?.filter((item) => item?.id === canonical.id);
      if (candidates?.length !== 1) continue;
      guide = candidates[0];
      // Topic revisions retain the legacy title outside the revision record.
      const actual = projection(guide), expected = projection(canonical);
      if (!canonical.title) delete actual.title;
      if (!same(actual, expected) || guide.review?.status !== 'source-checked') continue;
    } catch { continue; }
    const revision = `${guide.id}@${canonical.version || 1}:${guide.review.checkedAt}`;
    const guideSources = canonical.sources.map((source, index) => ({
      id: `${guide.id}:source:${index}`, guideId: guide.id, revision, ...source,
    }));
    if (!guideSources.length) continue;
    sources.push(...guideSources);
    guides.push({ id: guide.id, title: canonical.title || guide.title, revision,
      approvedForAIText: true, mode: 'local-fictional', summary: canonical.summary });
    let heading = canonical.title || guide.title;
    canonical.body.forEach((block, blockIndex) => {
      if (block.type === 'heading') heading = block.text;
      const texts = block.type === 'list' ? block.items : !block.type || block.type === 'paragraph' ? [block.text] : [];
      texts.forEach((text, itemIndex) => passages.push({
        id: `${guide.id}:passage:${blockIndex}:${itemIndex}`, guideId: guide.id, revision,
        heading: block.heading || heading, text, sourceIds: guideSources.map((source) => source.id),
      }));
    });
  }
  return freeze(clone({ revision: CORPUS_REVISION, policyVersion: POLICY_VERSION, guides, passages, sources }));
}

const normalize = (text) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
const followup = (text) => /\b(simpler|simplify|shorter|summarise|summarize|explain that|what about that|tell me more|what else|those questions|these questions|which one|why is that|make it|in plain english)\b/.test(text);

function questionIntent(request) {
  const current = normalize(request.question);
  const previous = [...request.history].reverse().find((message) => message.role === 'user' && !followup(normalize(message.text)));
  const text = followup(current) && previous ? `${normalize(previous.text)} ${current}` : current;
  // This is a conservative fixture boundary, not a clinical classifier.
  if (/\b(diagnos\w*|prescri\w*|dosage|dose|interaction\w*|treat\w*)\b|\bdo i have\b|\bshould i (?:start|stop|take|double|increase|reduce)\b|\b(?:chest pain|can't breathe|cannot breathe|kill myself)\b/.test(text)) return { kind: 'out-of-scope', text };
  if (/\b(results?|blood|lab|test|tests|fasting|reference range)\b/.test(text)) return { guideId: 'test-questions', text,
    definition: /\b(?:what (?:is|are)|meaning of|define|means?)\b/.test(text) && !/\b(?:question|ask|prepar|results? (?:arriv|late|delay))/.test(text) };
  if (/\b(after|leav\w*|follow-up|follow up|next step|next steps|written instructions)\b/.test(text)) return { guideId: 'before-you-leave', text };
  if (/\b(nutrition|food|foods|diet|sugar|sugars|salt|label|labels|eat|eating)\b/.test(text)) return { guideId: 'nutrition', text };
  if (/\b(exercise|fitness|movement|active|activity|sedentary|walking|gym)\b/.test(text)) return { guideId: 'fitness', text };
  if (/\b(visit|appointment|doctor|clinic|bring|pack|prepare|preparation|medicine list|medicines list|take along)\b/.test(text)) return { guideId: 'prepare-visit', text };
  if (request.context.guideIds.length && /\b(?:guide|article|explain|summary|summarise|summarize|simpler|more|this|that)\b/.test(current)) return { guideId: request.context.guideIds[0], text };
  return { kind: 'insufficient-evidence', text };
}

function retrieveReferences(request, corpus) {
  const intent = questionIntent(request);
  if (!intent.guideId || intent.definition) return [];
  const allowed = request.context.guideIds;
  if (allowed.length && !allowed.includes(intent.guideId)) return [];
  const terms = new Set(intent.text.split(' ').filter((word) => word.length > 3));
  return corpus.passages.filter((passage) => passage.guideId === intent.guideId)
    .map((passage, index) => {
      const body = normalize(`${passage.heading} ${passage.text}`);
      const lexical = body.split(' ').reduce((score, word) => score + (terms.has(word) ? 1 : 0), 0);
      const results = /\bresults?\b/.test(intent.text) && /\bresults?\b/.test(body) ? 3 : 0;
      const delayed = /\b(?:late|delay\w*|not arrived)\b/.test(intent.text) && /\b(?:contact|not arrived|delayed)\b/.test(body) ? 5 : 0;
      return { passage, index, score: lexical + results + delayed };
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, followup(normalize(request.question)) && /\b(?:simpler|simplify|shorter|make it)\b/.test(normalize(request.question)) ? 1 : 3)
    .map(({ passage }) => passage);
}

module.exports = { createReferenceCorpus, questionIntent, retrieveReferences, POLICY_VERSION, CORPUS_REVISION };
