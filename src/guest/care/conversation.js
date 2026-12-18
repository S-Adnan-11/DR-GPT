const { createReferenceCorpus, questionIntent, retrieveReferences, POLICY_VERSION } = require('./referenceCorpus');

const LIMITS = Object.freeze({ bodyBytes: 64 * 1024, questionCharacters: 4000, historyMessages: 8, sessionMessages: 48,
  excerptCharacters: 16000, selectedExcerpts: 4, guides: 4, retrievalPassages: 4,
  responseBytes: 32 * 1024, responseCharacters: 8192, sections: 8, proposals: 3, clientDeadlineMs: 25000 });
const TASKS = ['general-information', 'explain-guide', 'explain-document', 'prepare-visit', 'summarise-visit-notes', 'medicine-information'];
const KINDS = ['supported', 'clarification', 'insufficient-evidence', 'out-of-scope'];
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Object.keys(descriptors).every((key) => keys.includes(key) && own(descriptors[key], 'value') && descriptors[key].enumerable);
}
const exact = (value, keys) => record(value, keys) && Object.keys(value).length === keys.length;
const characters = (value) => [...value].length;
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max * 2 && characters(value) <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
const identifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const unique = (values) => new Set(values).size === values.length;
const clone = (value) => JSON.parse(JSON.stringify(value));
const contextIdentity = (context) => JSON.stringify([context.guideIds,
  context.selectedExcerpts.map(({ id, kind, reviewed, text }) => [id, kind, reviewed, text])]);
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function bytes(value) {
  let length = 0;
  for (const character of JSON.stringify(value)) { const point = character.codePointAt(0); length += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4; }
  return length;
}
const invalid = (error) => ({ ok: false, error });
const safeAnswerText = (value, max) => text(value, max) && !/(?:https?:|javascript:|data:|file:|ftp:|tel:|intent:|mailto:|www\.)|<\/?[a-z][^>]*>/i.test(value);

function validateContext(context, corpus) {
  if (!exact(context, ['guideIds', 'selectedExcerpts']) || !Array.isArray(context.guideIds) || context.guideIds.length > LIMITS.guides || !unique(context.guideIds) ||
    context.guideIds.some((id) => !identifier(id) || !corpus.guides.some((guide) => guide.id === id)) || !Array.isArray(context.selectedExcerpts) || context.selectedExcerpts.length > LIMITS.selectedExcerpts) return false;
  let total = 0;
  for (const excerpt of context.selectedExcerpts) {
    if (!exact(excerpt, ['id', 'text', 'kind', 'reviewed']) || !identifier(excerpt.id) || !text(excerpt.text, LIMITS.excerptCharacters) || !['document', 'notes'].includes(excerpt.kind) || excerpt.reviewed !== true) return false;
    total += characters(excerpt.text);
  }
  return total <= LIMITS.excerptCharacters && unique(context.selectedExcerpts.map((excerpt) => excerpt.id));
}

function validateRequest(request, corpus) {
  try {
    if (!exact(request, ['schemaVersion', 'requestId', 'task', 'locale', 'policyVersion', 'corpusRevision', 'generation', 'question', 'history', 'context']) ||
      request.schemaVersion !== 1 || !identifier(request.requestId) || !TASKS.includes(request.task) || request.locale !== 'en' || request.policyVersion !== POLICY_VERSION ||
      request.corpusRevision !== corpus.revision || !Number.isSafeInteger(request.generation) || request.generation < 1) return invalid('This question uses an unsupported conversation format.');
    if (!text(request.question, LIMITS.questionCharacters)) return invalid('Write a question using up to 4,000 characters.');
    if (!Array.isArray(request.history) || request.history.length > LIMITS.historyMessages || request.history.some((message) => !exact(message, ['role', 'text']) || !['user', 'assistant'].includes(message.role) || !text(message.text, LIMITS.responseCharacters))) return invalid('Start a new conversation to reduce the previous context.');
    if (!validateContext(request.context, corpus)) return invalid('Choose available guides and review the selected text before continuing.');
    if (request.task === 'explain-document' && !request.context.selectedExcerpts.some((excerpt) => excerpt.kind === 'document') ||
      request.task === 'summarise-visit-notes' && !request.context.selectedExcerpts.some((excerpt) => excerpt.kind === 'notes') ||
      request.task === 'explain-guide' && !request.context.guideIds.length) return invalid('Select the context needed for this question.');
    if (bytes(request) > LIMITS.bodyBytes) return invalid('There is too much selected text. Shorten it or start a new conversation.');
    return { ok: true, request: freeze(clone(request)) };
  } catch { return invalid('This question could not be prepared. Review the selected context and try again.'); }
}

function validateResponse(response, options = {}) {
  try {
    const { request, corpus } = options;
    if (!validateRequest(request, corpus).ok) return invalid('The reply has no compatible request.');
    const references = retrieveReferences(request, corpus);
    if (!validateRequest(request, corpus).ok || !exact(response, ['schemaVersion', 'requestId', 'task', 'policyVersion', 'corpusRevision', 'generation', 'completion', 'kind', 'sections', 'proposals']) ||
      response.schemaVersion !== 1 || response.requestId !== request.requestId || response.task !== request.task || response.policyVersion !== request.policyVersion ||
      response.corpusRevision !== request.corpusRevision || response.generation !== request.generation || response.completion !== 'final' || !KINDS.includes(response.kind) ||
      !Array.isArray(response.sections) || !response.sections.length || response.sections.length > LIMITS.sections || !Array.isArray(response.proposals) || response.proposals.length > LIMITS.proposals) return invalid('The reply was incomplete or could not be checked. Try again or keep reading.');
    const cited = new Set(), sections = [];
    let outputCharacters = 0;
    for (const section of response.sections) {
      if (!exact(section, ['heading', 'text', 'passageIds', 'excerptIds']) || !safeAnswerText(section.heading, 120) || !safeAnswerText(section.text, LIMITS.responseCharacters) ||
        !Array.isArray(section.passageIds) || section.passageIds.length > LIMITS.retrievalPassages || !unique(section.passageIds) ||
        !Array.isArray(section.excerptIds) || section.excerptIds.length > 1 || !unique(section.excerptIds) || section.passageIds.length && section.excerptIds.length) return invalid('The reply contained unsupported content. Your guides and plans are still available.');
      const selected = section.passageIds.map((id) => references.find((passage) => passage.id === id));
      if (selected.some((passage) => !passage || !corpus.passages.some((canonical) => canonical.id === passage.id && canonical.text === passage.text))) return invalid('The reply referred to unavailable sources.');
      if (section.excerptIds.length) {
        const excerpt = request.context.selectedExcerpts.find((item) => item.id === section.excerptIds[0]);
        if (!excerpt || section.text !== excerpt.text) return invalid('The reply changed the text you reviewed.');
      }
      if (response.kind === 'supported' && !selected.length && !section.excerptIds.length) return invalid('The reply needs supporting references.');
      selected.forEach((passage) => passage.sourceIds.forEach((id) => cited.add(id)));
      outputCharacters += characters(section.heading) + characters(section.text);
      sections.push({ heading: section.heading, text: section.text, sourceIds: [...new Set(selected.flatMap((passage) => passage.sourceIds))], excerptIds: [...section.excerptIds] });
    }
    for (const proposal of response.proposals) {
      if (!record(proposal, ['type', 'text', 'guideId']) || !own(proposal, 'type') || !own(proposal, 'text') || proposal.type !== 'question' || !safeAnswerText(proposal.text, 400) || !proposal.text.trim().endsWith('?') ||
        own(proposal, 'guideId') && (!identifier(proposal.guideId) || ![...cited].some((id) => corpus.sources.some((source) => source.id === id && source.guideId === proposal.guideId)))) return invalid('The reply included an unsupported action.');
      outputCharacters += characters(proposal.text);
    }
    if (outputCharacters > LIMITS.responseCharacters || bytes(response) > LIMITS.responseBytes) return invalid('The reply was too long. Ask a shorter question.');
    const sources = [...cited].map((id) => corpus.sources.find((source) => source.id === id));
    if (sources.some((source) => !source)) return invalid('The reply referred to unavailable sources.');
    return { ok: true, answer: freeze(clone({ kind: response.kind, sections, sources, proposals: response.proposals })) };
  } catch { return invalid('The reply could not be checked. Your guides and plans are still available.'); }
}

function deterministicAdapter(request, { references }) {
  const intent = questionIntent(request), sections = [], proposals = [];
  let kind = intent.kind || (references.length ? 'supported' : 'insufficient-evidence');
  const section = (heading, value, passageIds = [], excerptIds = []) => ({ heading, text: value, passageIds, excerptIds });
  if (intent.kind === 'out-of-scope') {
    sections.push(section('A limit of this example', 'This fictional example cannot assess symptoms, interpret personal results or recommend treatment. You can keep a question for your care team. If you think it is an emergency, seek local emergency help.'));
  } else if (request.context.selectedExcerpts.length) {
    const excerpt = request.context.selectedExcerpts[0];
    sections.push(section('Text you reviewed', excerpt.text, [], [excerpt.id]));
    // Supplied wording is never promoted into independent medical evidence.
    kind = 'clarification';
    sections.push(section('A question for your care team', 'Which term or instruction would you like explained? This fictional example can help organise a question, but cannot interpret a personal result.'));
    proposals.push({ type: 'question', text: 'What does this wording mean, and what should I ask about it?' });
  } else if (references.length) {
    references.forEach((passage) => sections.push(section(passage.heading, passage.text, [passage.id])));
    const guideId = references[0].guideId;
    const questions = { 'prepare-visit': 'Which questions should we focus on during this visit?',
      'test-questions': /\bresults?\b/i.test(intent.text) ? 'When should I expect the results, and how will I receive them?' : 'What is this test for?',
      'before-you-leave': 'What should happen next, and when?', nutrition: 'How could I adapt food choices to my needs?', fitness: 'What movement would suit my abilities?' };
    proposals.push({ type: 'question', text: questions[guideId], guideId });
  } else {
    sections.push(section('Choose a useful next step', intent.definition
      ? 'This fictional example has no eligible reference that defines that term. You can keep a question for your care team.'
      : 'I can show the available visit, test, food and movement guidance. What would you like to prepare or understand? This is a fictional example, with no live AI connection.'));
    if (intent.definition) proposals.push({ type: 'question', text: 'What does this term mean, and why is it relevant to my care?' });
  }
  return { schemaVersion: 1, requestId: request.requestId, task: request.task, policyVersion: request.policyVersion,
    corpusRevision: request.corpusRevision, generation: request.generation, completion: 'final', kind, sections, proposals };
}

let sequence = 0;
function createConversation({ catalog, adapter = deterministicAdapter, id, now = Date.now } = {}) {
  const corpus = createReferenceCorpus(catalog), listeners = new Set();
  const identity = typeof id === 'function' ? id() : id || `local-${now()}-${++sequence}`;
  if (!identifier(identity) || identity.length > 80 || typeof adapter !== 'function') throw new TypeError('Invalid local conversation configuration.');
  let value = freeze({ generation: 0, status: 'idle', messages: [], historyStartIndex: 0, context: { guideIds: [], selectedExcerpts: [] }, error: null });
  let operation = null, requestNumber = 0;
  function publish(change) {
    value = freeze({ ...value, ...change });
    listeners.forEach((listener) => { try { listener(value); } catch { /* A view listener cannot change request admission. */ } });
    return value;
  }
  function invalidate() {
    if (operation) { clearTimeout(operation.timer); operation.controller?.abort(); operation.resolve(null); operation = null; }
    return value.generation + 1;
  }
  function cancel() { const generation = invalidate(); return publish({ generation, status: 'cancelled', error: null }); }
  function reset() { const generation = invalidate(); return publish({ generation, status: 'idle', messages: [], historyStartIndex: 0, context: { guideIds: [], selectedExcerpts: [] }, error: null }); }
  function setContext(context) {
    const generation = invalidate();
    try {
      if (!validateContext(context, corpus)) { publish({ generation, status: 'unavailable', error: 'Choose available guides and review the selected text before continuing.' }); return false; }
      // Old answers can quote removed context. Keep the visible transcript, but never
      // carry any part of that earlier exchange across a changed context selection.
      const historyStartIndex = contextIdentity(context) === contextIdentity(value.context) ? value.historyStartIndex : value.messages.length;
      publish({ generation, status: 'idle', context: freeze(clone(context)), historyStartIndex, error: null }); return true;
    } catch { publish({ generation, status: 'unavailable', error: 'This context could not be selected.' }); return false; }
  }
  async function send(question) {
    const generation = invalidate(), requestId = `${identity}:request-${++requestNumber}`;
    if (value.messages.length + 2 > LIMITS.sessionMessages) return publish({ generation, status: 'unavailable',
      error: 'This temporary conversation is full. Start a new conversation to continue.' });
    const context = value.context;
    const task = context.selectedExcerpts.some((excerpt) => excerpt.kind === 'document') ? 'explain-document'
      : context.selectedExcerpts.length ? 'summarise-visit-notes' : context.guideIds.length ? 'explain-guide' : 'general-information';
    const checked = validateRequest({ schemaVersion: 1, requestId, task, locale: 'en', policyVersion: POLICY_VERSION,
      corpusRevision: corpus.revision, generation, question, history: value.messages.slice(value.historyStartIndex).slice(-LIMITS.historyMessages).map(({ role, text: body }) => ({ role, text: body })), context }, corpus);
    if (!checked.ok) return publish({ generation, status: 'unavailable', error: checked.error });
    const request = checked.request, references = freeze(retrieveReferences(request, corpus));
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let resolveCancellation;
    const cancelled = new Promise((resolve) => { resolveCancellation = resolve; });
    const current = { generation, controller, resolve: resolveCancellation, timer: null };
    operation = current;
    publish({ generation, status: 'pending', error: null, messages: [...value.messages, freeze({ id: `${requestId}:user`, role: 'user', text: request.question, fictional: true })] });
    try {
      if (operation !== current || value.generation !== generation) return value;
      const response = await Promise.race([
        Promise.resolve().then(() => operation === current && value.generation === generation
          ? adapter(request, Object.freeze({ references, signal: controller?.signal })) : null),
        cancelled,
        new Promise((resolve, reject) => { current.timer = setTimeout(() => reject(new Error('deadline')), LIMITS.clientDeadlineMs); }),
      ]);
      if (operation !== current || value.generation !== generation) return value;
      clearTimeout(current.timer); operation = null;
      const answer = validateResponse(response, { request, corpus, references });
      if (!answer.ok) return publish({ status: 'unavailable', error: answer.error });
      const message = { id: `${requestId}:assistant`, role: 'assistant', text: answer.answer.sections.map((section) => section.text).join('\n\n'), ...answer.answer, fictional: true };
      return publish({ status: 'complete', error: null, messages: [...value.messages, freeze(message)] });
    } catch {
      if (operation !== current || value.generation !== generation) return value;
      clearTimeout(current.timer); operation = null; controller?.abort();
      return publish({ status: 'unavailable', error: 'The fictional reply is unavailable. Try again or keep reading your guides.' });
    }
  }
  return { state: () => value, subscribe(listener) { if (typeof listener !== 'function') throw new TypeError('A conversation listener is required.'); listeners.add(listener); return () => listeners.delete(listener); }, send, setContext, cancel, reset };
}

module.exports = { createConversation, validateRequest, validateResponse, deterministicAdapter, LIMITS, POLICY_VERSION };
