const VERSION = 1;
const MAX_WORKSPACE_BYTES = 1024 * 1024;
const utf8Length = (value) => {
  let bytes = 0;
  for (const character of value) { const point = character.codePointAt(0); bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4; }
  return bytes;
};
const { QUESTIONS } = require('../store');
const { VISIT_QUESTIONS } = require('../visitQuestions');
const { validateDeliveryPolicy, deliveryWindow } = require('./deliveryPolicy');
const COLLECTIONS = ['threads', 'visits', 'questions', 'notes', 'documents', 'medications', 'reminders', 'medicationReports'];
const FIELDS = {
  threads: ['title'], visits: ['threadId', 'title', 'when', 'timeZone', 'facilityId', 'status', 'bookingConfirmed'],
  questions: ['threadId', 'visitId', 'text', 'checked', 'origin', 'guideId', 'legacyQuestionId', 'legacyVisitQuestionId'],
  notes: ['threadId', 'visitId', 'text'], documents: ['threadId', 'visitId', 'title', 'text', 'reviewed', 'source', 'originalRetained'],
  medications: ['threadId', 'visitId', 'name', 'instructions', 'confirmed', 'clinicallyVerified'],
  medicationReports: ['threadId', 'visitId', 'medicationId', 'event', 'occurredAt', 'source', 'confirmed'],
  reminders: ['threadId', 'visitId', 'revision', 'title', 'kind', 'when', 'timeZone', 'medicationId', 'status', 'platformId', 'notificationContent', 'confirmed', 'deliveryPolicy', 'intentVersion'],
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const makeId = (kind) => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

function failure(code, message) { const error = new Error(message); error.code = code; return error; }
function text(value, label, maximum = 4000, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return '';
  if (typeof value !== 'string' || value.length > maximum * 2 || !value.trim() || Array.from(value).length > maximum || /\u0000/.test(value)) throw failure('invalid', `Check ${label}.`);
  return value.trim();
}
function zone(value = 'Africa/Lagos') {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return value; }
  catch { throw failure('invalid', 'Choose a supported time zone.'); }
}
function instant(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw failure('invalid', 'Include the date, time and time zone.');
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) throw failure('invalid', 'Choose a valid calendar date.');
  return new Date(value).toISOString();
}
function empty() { return { schemaVersion: VERSION, mode: 'fictional', revision: 0, ...Object.fromEntries(COLLECTIONS.map((kind) => [kind, []])) }; }

function validateWorkspace(value) {
  if (!value || value.schemaVersion !== VERSION || value.mode !== 'fictional' || !Number.isSafeInteger(value.revision) || value.revision < 0) throw failure('unreadable', 'This saved workspace needs recovery. Its contents have not been replaced.');
  // This optional collection was absent in earlier schema-one workspaces. Copy
  // before normalizing so reading never rewrites or mutates the retained input.
  value = clone(value);
  if (!Object.hasOwn(value, 'medicationReports')) value.medicationReports = [];
  if (Object.keys(value).some((key) => !['schemaVersion', 'mode', 'revision', 'legacy', ...COLLECTIONS].includes(key))) throw failure('unreadable', 'The saved workspace contains unsupported fields.');
  if (value.legacy) {
    if (value.legacy.version !== 1 || !['guides', 'facilities', 'checklist', 'visitQuestions'].every((key) => Array.isArray(value.legacy[key]) && value.legacy[key].length <= 500 && value.legacy[key].every((id) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)))) throw failure('unreadable', 'The previous saved items could not be imported.');
  }
  const ids = new Set();
  for (const kind of COLLECTIONS) {
    if (!Array.isArray(value[kind]) || value[kind].length > 500) throw failure('unreadable', 'The saved workspace is outside supported limits.');
    for (const record of value[kind]) {
      if (!record || typeof record.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(record.id) || ids.has(record.id)) throw failure('unreadable', 'A saved record is invalid.');
      if (Object.keys(record).some((key) => !['id', 'createdAt', ...FIELDS[kind]].includes(key))) throw failure('unreadable', 'A saved record contains unsupported fields.');
      ids.add(record.id);
      if (typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) throw failure('unreadable', 'A saved record date is invalid.');
    }
  }
  const has = (kind, id) => !id || value[kind].some((record) => record.id === id);
  for (const kind of COLLECTIONS.filter((name) => name !== 'threads')) for (const record of value[kind]) {
    if (!has('threads', record.threadId) || !has('visits', record.visitId)) throw failure('unreadable', 'A saved record link is invalid.');
    if (record.visitId && value.visits.find((visit) => visit.id === record.visitId).threadId !== record.threadId) throw failure('unreadable', 'A saved visit link is inconsistent.');
  }
  for (const record of value.threads) text(record.title, 'thread title', 160);
  for (const record of value.visits) {
    text(record.title, 'visit title', 160); instant(record.when); zone(record.timeZone);
    if (!['planned', 'completed', 'cancelled'].includes(record.status) || record.bookingConfirmed !== false) throw failure('unreadable', 'A personal visit status is invalid.');
  }
  for (const kind of ['questions', 'notes']) for (const record of value[kind]) {
    text(record.text, kind === 'questions' ? 'question' : 'note');
    if (kind === 'questions' && (typeof record.checked !== 'boolean' || !['user', 'fictional-assistant', 'guide', 'legacy'].includes(record.origin))) throw failure('unreadable', 'A saved question is invalid.');
  }
  for (const record of value.documents) {
    text(record.title, 'document title', 160); text(record.text, 'reviewed text', 16000);
    if (record.reviewed !== true || record.originalRetained !== false || record.source !== 'user-confirmed-text') throw failure('unreadable', 'A saved document was not reviewed.');
  }
  for (const record of value.medications) {
    text(record.name, 'medicine name', 160); text(record.instructions, 'your recorded instructions', 2000, true);
    if (record.confirmed !== true || record.clinicallyVerified !== false) throw failure('unreadable', 'A medicine record needs review.');
  }
  for (const record of value.medicationReports) {
    if (!record.medicationId || !has('medications', record.medicationId) || !['taken', 'skipped'].includes(record.event) || !instant(record.occurredAt) || record.source !== 'user' || record.confirmed !== true) throw failure('unreadable', 'A medicine report needs review.');
    const medication = value.medications.find((item) => item.id === record.medicationId);
    if ((record.threadId || null) !== (medication.threadId || null) || (record.visitId || null) !== (medication.visitId || null)) throw failure('unreadable', 'A medicine report link is inconsistent.');
  }
  for (const record of value.reminders) {
    text(record.title, 'reminder title', 160); instant(record.when); zone(record.timeZone);
    if (!['visit', 'medication', 'follow-up'].includes(record.kind) || !['saved', 'scheduled', 'unavailable', 'expired', 'cancelled', 'cancel-pending'].includes(record.status)) throw failure('unreadable', 'A reminder is invalid.');
    if (!record.when || record.confirmed !== true || record.notificationContent !== 'generic' || record.revision !== undefined && (!Number.isSafeInteger(record.revision) || record.revision < 0) || record.platformId !== null && (typeof record.platformId !== 'string' || record.platformId !== `drgpt:${record.id}`)) throw failure('unreadable', 'A reminder needs review.');
    if (record.medicationId && !has('medications', record.medicationId) && !['cancelled', 'cancel-pending'].includes(record.status)) throw failure('unreadable', 'A medicine reminder link is invalid.');
    if (record.intentVersion !== undefined && (!Number.isSafeInteger(record.intentVersion) || record.intentVersion < 1)) throw failure('unreadable', 'A reminder intent is invalid.');
    if (record.deliveryPolicy !== undefined) {
      try { validateDeliveryPolicy(record.deliveryPolicy); if (!record.intentVersion) throw Error(); }
      catch { throw failure('unreadable', 'A reminder delivery window needs review.'); }
    }
  }
  const serialized = JSON.stringify(value);
  if (serialized.length > MAX_WORKSPACE_BYTES || utf8Length(serialized) > MAX_WORKSPACE_BYTES) throw failure('limit', 'The fictional workspace has reached its storage limit.');
  return clone(value);
}

function createWorkspace({ adapter, id = makeId, now = () => new Date().toISOString(), catalog } = {}) {
  if (!adapter || adapter.syntheticOnly !== true || typeof adapter.read !== 'function' || typeof adapter.write !== 'function') throw failure('configuration', 'Fictional workspace storage is not configured.');
  let data = empty(), status = 'loading', error = null, loaded = false, queue = Promise.resolve(), loading;
  const listeners = new Set();
  const snapshot = () => ({ ...clone(data), status, error, storage: adapter.persistence || 'session', encryptionVerified: adapter.encryptionVerified === true });
  const publish = () => { const value = snapshot(); for (const listener of listeners) { try { listener(value); } catch { /* A view listener must not undo a committed write. */ } } return value; };
  async function load() {
    if (loaded) return snapshot();
    if (loading) return loading;
    loading = (async () => {
      try { const saved = await adapter.read(); data = saved === null ? empty() : validateWorkspace(saved); status = adapter.persistence === 'session' ? 'session' : 'ready'; loaded = true; error = null; }
      catch (reason) { status = reason.code === 'unreadable' || reason instanceof SyntaxError ? 'unreadable' : 'unavailable'; error = status === 'unreadable' ? 'The saved workspace could not be read. It has not been replaced.' : 'Workspace storage is unavailable. Reading is still available.'; }
      return publish();
    })();
    return loading;
  }
  function mutate(change, verifyReadback = false) {
    const operation = queue.then(async () => {
      await load();
      if (!loaded || ['unreadable', 'unavailable'].includes(status)) throw failure(status, error);
      const next = clone(data); change(next); next.revision += 1;
      const checked = validateWorkspace(next);
      try {
        await adapter.write(checked);
        if (verifyReadback && JSON.stringify(validateWorkspace(await adapter.read())) !== JSON.stringify(checked)) throw failure('readback', 'Import readback did not match.');
      }
      catch {
        // A failed acknowledgement may follow a completed write. Reload before another mutation.
        status = 'unavailable'; loaded = false; loading = null;
        error = 'The save could not be confirmed. Reopen your plan before trying again.';
        publish(); throw failure('write-failed', error);
      }
      data = checked; error = null; return publish();
    });
    queue = operation.catch(() => {}); return operation;
  }
  const find = (state, kind, value) => { const record = state[kind].find((item) => item.id === value); if (!record) throw failure('missing', 'This saved item is no longer available.'); return record; };
  const created = (kind) => ({ id: text(id(kind), 'record ID', 100), createdAt: now() });
  const links = (state, input) => {
    const threadId = input.threadId || null, visitId = input.visitId || null;
    if (threadId) find(state, 'threads', threadId);
    if (visitId && find(state, 'visits', visitId).threadId !== threadId) throw failure('invalid', 'Choose a visit from this thread.');
    return { threadId, visitId };
  };
  const uniqueVisit = (state, visit, excludedId) => {
    if (visit.status === 'planned' && state.visits.some((existing) => existing.id !== excludedId && existing.status === 'planned' && existing.threadId === visit.threadId && existing.title === visit.title && existing.when === visit.when && existing.facilityId === visit.facilityId)) throw failure('duplicate', 'This visit is already in your plan.');
  };
  function createThread(input) { return mutate((state) => { state.threads.push({ ...created('thread'), title: text(input.title, 'thread title', 160) }); }); }
  function renameThread(recordId, title) { return mutate((state) => { find(state, 'threads', recordId).title = text(title, 'thread title', 160); }); }
  function createVisit(input) {
    return mutate((state) => {
      let threadId = input.threadId || null;
      if (threadId && input.newThreadTitle) throw failure('invalid', 'Choose an existing thread or create one.');
      if (input.newThreadTitle) { const thread = { ...created('thread'), title: text(input.newThreadTitle, 'thread title', 160) }; state.threads.push(thread); threadId = thread.id; }
      if (threadId) find(state, 'threads', threadId);
      const title = text(input.title, 'visit title', 160), when = instant(input.when), timeZone = zone(input.timeZone);
      const facilityId = input.facilityId || null;
      if (facilityId && catalog && !catalog.facilities.some((facility) => facility.id === facilityId)) throw failure('invalid', 'This facility is no longer in the directory.');
      const visit = { ...created('visit'), threadId, title, when, timeZone, facilityId, status: 'planned', bookingConfirmed: false };
      uniqueVisit(state, visit); state.visits.push(visit);
    });
  }
  function updateVisit(recordId, patch) {
    return mutate((state) => {
      if (!patch || Object.keys(patch).some((key) => !['title', 'when', 'timeZone', 'facilityId', 'status'].includes(key))) throw failure('invalid', 'Check the visit changes.');
      const visit = find(state, 'visits', recordId);
      const previousWhen = visit.when, previousZone = visit.timeZone;
      if ('title' in patch) visit.title = text(patch.title, 'visit title', 160);
      if ('when' in patch) visit.when = instant(patch.when);
      if ('timeZone' in patch) visit.timeZone = zone(patch.timeZone);
      if ('facilityId' in patch) {
        if (patch.facilityId && catalog && !catalog.facilities.some((facility) => facility.id === patch.facilityId)) throw failure('invalid', 'This facility is no longer in the directory.');
        visit.facilityId = patch.facilityId || null;
      }
      if ('status' in patch) visit.status = patch.status;
      uniqueVisit(state, visit, visit.id);
      const timingChanged = previousWhen !== visit.when || previousZone !== visit.timeZone;
      for (const reminder of state.reminders.filter((record) => record.visitId === recordId)) {
        if (['cancelled', 'expired'].includes(reminder.status)) continue;
        if (visit.status === 'cancelled' || reminder.kind === 'visit' && (timingChanged || visit.status === 'completed')) {
          reminder.status = 'cancel-pending'; reminder.revision = (reminder.revision || 0) + 1;
          reminder.intentVersion = (reminder.intentVersion || 0) + 1;
        }
      }
    });
  }
  function addQuestion(input) {
    return mutate((state) => {
      const ownership = links(state, input), content = text(input.text, 'question');
      if (state.questions.some((question) => question.threadId === ownership.threadId && question.visitId === ownership.visitId && question.text === content)) throw failure('duplicate', 'This question is already in your plan.');
      const origin = input.origin || 'user';
      if (!['user', 'fictional-assistant', 'guide', 'legacy'].includes(origin)) throw failure('invalid', 'Question origin is invalid.');
      if (input.guideId && catalog && !catalog.guides.some((guide) => guide.id === input.guideId)) throw failure('invalid', 'This guide is no longer available.');
      state.questions.push({ ...created('question'), ...ownership, text: content, checked: false, origin, guideId: input.guideId || null });
    });
  }
  function confirmQuestion(input) {
    return mutate((state) => {
      let threadId = input.threadId || null, visitId = input.visitId || null;
      if (!threadId) {
        const thread = { ...created('thread'), title: text(input.newThreadTitle, 'thread title', 160) };
        state.threads.push(thread); threadId = thread.id;
      } else find(state, 'threads', threadId);
      if (input.newVisitTitle) {
        if (visitId) throw failure('invalid', 'Choose an existing visit or create one.');
        const visit = { ...created('visit'), threadId, title: text(input.newVisitTitle, 'visit title', 160), when: instant(input.when), timeZone: zone(input.timeZone), facilityId: null, status: 'planned', bookingConfirmed: false };
        uniqueVisit(state, visit);
        state.visits.push(visit); visitId = visit.id;
      }
      const ownership = links(state, { threadId, visitId }), content = text(input.text, 'question');
      const origin = input.origin || 'user';
      if (!['user', 'fictional-assistant', 'guide'].includes(origin)) throw failure('invalid', 'Question origin is invalid.');
      if (input.guideId && catalog && !catalog.guides.some((guide) => guide.id === input.guideId)) throw failure('invalid', 'This guide is no longer available.');
      if (state.questions.some((question) => question.threadId === threadId && question.visitId === visitId && question.text === content)) throw failure('duplicate', 'This question is already in your plan.');
      state.questions.push({ ...created('question'), ...ownership, text: content, checked: false, origin, guideId: input.guideId || null });
    });
  }
  function importLegacy(input) {
    return mutate((state) => {
      if (state.legacy) throw failure('already-imported', 'Your earlier checklist has already been copied.');
      if (!input || input.version !== 1) throw failure('invalid', 'The earlier saved items are unavailable.');
      const legacy = { version: 1 };
      for (const key of ['guides', 'facilities', 'checklist', 'visitQuestions']) {
        const values = input[key] === undefined && ['facilities', 'visitQuestions'].includes(key) ? [] : input[key];
        if (!Array.isArray(values) || values.length > 500 || !values.every((value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value))) throw failure('invalid', 'The earlier saved items need recovery.');
        legacy[key] = [...new Set(values)];
      }
      state.legacy = legacy;
      const thread = { ...created('thread'), title: 'Your earlier preparation' };
      state.threads.push(thread);
      for (const question of QUESTIONS) state.questions.push({ ...created('question'), threadId: thread.id, visitId: null, text: question.text, checked: legacy.checklist.includes(question.id), origin: 'legacy', guideId: 'prepare-visit', legacyQuestionId: question.id });
      for (const selected of legacy.visitQuestions) {
        const question = VISIT_QUESTIONS.find((item) => item.id === selected);
        if (question) state.questions.push({ ...created('question'), threadId: thread.id, visitId: null, text: question.question, checked: false, origin: 'legacy', guideId: question.guideId, legacyVisitQuestionId: selected });
      }
    }, true);
  }
  const toggleQuestion = (recordId) => mutate((state) => { const question = find(state, 'questions', recordId); question.checked = !question.checked; });
  const addNote = (input) => mutate((state) => { state.notes.push({ ...created('note'), ...links(state, input), text: text(input.text, 'note') }); });
  const saveDocument = (input) => mutate((state) => {
    if (input.reviewed !== true) throw failure('review-required', 'Review the text before saving it.');
    state.documents.push({ ...created('document'), ...links(state, input), title: text(input.title, 'document title', 160), text: text(input.text, 'reviewed text', 16000), reviewed: true, source: 'user-confirmed-text', originalRetained: false });
  });
  const saveMedication = (input) => mutate((state) => {
    if (input.confirmed !== true) throw failure('confirmation-required', 'Confirm the medicine fields before saving.');
    state.medications.push({ ...created('medication'), ...links(state, input), name: text(input.name, 'medicine name', 160), instructions: text(input.instructions, 'your recorded instructions', 2000, true), confirmed: true, clinicallyVerified: false });
  });
  function reportFields(state, input, excludedId) {
    if (!input || input.confirmed !== true || Object.keys(input).some((key) => !['medicationId', 'event', 'occurredAt', 'confirmed'].includes(key))) throw failure('confirmation-required', 'Review and confirm your medicine report.');
    const medication = find(state, 'medications', input.medicationId), occurredAt = instant(input.occurredAt);
    if (!['taken', 'skipped'].includes(input.event) || !occurredAt || Date.parse(occurredAt) > Date.parse(now())) throw failure('invalid', 'Choose what you are reporting and a time that has already occurred.');
    if (state.medicationReports.some((record) => record.id !== excludedId && record.medicationId === medication.id && record.occurredAt === occurredAt)) throw failure('duplicate', 'A report already exists for this medicine and time. Review that report to make a correction.');
    return { threadId: medication.threadId || null, visitId: medication.visitId || null, medicationId: medication.id, event: input.event, occurredAt, source: 'user', confirmed: true };
  }
  const reportMedication = (input) => mutate((state) => { state.medicationReports.push({ ...created('medication-report'), ...reportFields(state, input) }); });
  const updateMedicationReport = (recordId, input) => mutate((state) => {
    const report = find(state, 'medicationReports', recordId);
    if (input?.medicationId !== report.medicationId) throw failure('invalid', 'A report stays with its original medicine record.');
    Object.assign(report, reportFields(state, input, recordId));
  });
  const uniqueReminder = (state, reminder, excludedId) => {
    if (['cancelled', 'expired', 'cancel-pending'].includes(reminder.status)) return;
    if (state.reminders.some((existing) => existing.id !== excludedId && !['cancelled', 'expired'].includes(existing.status) && existing.title === reminder.title && existing.kind === reminder.kind && existing.when === reminder.when && existing.threadId === reminder.threadId && existing.visitId === reminder.visitId && existing.medicationId === reminder.medicationId)) throw failure('duplicate', 'This reminder is already in your plan.');
  };
  const updateMedication = (recordId, input) => mutate((state) => {
    if (!input || input.confirmed !== true || Object.keys(input).some((key) => !['name', 'instructions', 'confirmed'].includes(key))) throw failure('confirmation-required', 'Review and confirm the medicine fields.');
    const medication = find(state, 'medications', recordId);
    if ('name' in input) medication.name = text(input.name, 'medicine name', 160);
    if ('instructions' in input) {
      if (typeof input.instructions !== 'string') throw failure('invalid', 'Check your recorded instructions.');
      medication.instructions = text(input.instructions, 'your recorded instructions', 2000, true);
    }
  });
  const saveReminder = (input) => mutate((state) => {
    if (input.confirmed !== true) throw failure('confirmation-required', 'Confirm the reminder before saving.');
    const ownership = links(state, input), when = instant(input.when);
    if (!when) throw failure('invalid', 'Choose a reminder time.');
    const visit = ownership.visitId ? find(state, 'visits', ownership.visitId) : null;
    if (visit?.status === 'cancelled' || input.kind === 'visit' && visit?.status !== 'planned') throw failure('invalid', 'Choose an active visit plan before adding this reminder.');
    if (input.kind === 'medication' && !input.medicationId) throw failure('invalid', 'Choose a saved medicine record.');
    if (input.medicationId) find(state, 'medications', input.medicationId);
    const policy = input.deliveryPolicy === undefined ? undefined : validateDeliveryPolicy(input.deliveryPolicy);
    const expiresAt = policy ? deliveryWindow(when, policy).expiresAt : when;
    const reminder = { ...created('reminder'), ...ownership, revision: 1, intentVersion: 1, title: text(input.title, 'reminder title', 160), kind: input.kind, when, timeZone: zone(input.timeZone), medicationId: input.medicationId || null, status: Date.parse(expiresAt) <= Date.parse(now()) ? 'expired' : 'saved', platformId: null, notificationContent: 'generic', confirmed: true, ...(policy ? { deliveryPolicy: policy } : {}) };
    uniqueReminder(state, reminder); state.reminders.push(reminder);
  });
  function updateReminder(recordId, input) {
    return mutate((state) => {
      if (input.confirmed !== true || Object.keys(input).some((key) => !['confirmed', 'title', 'when', 'timeZone', 'cancelled', 'deliveryPolicy'].includes(key))) throw failure('confirmation-required', 'Review and confirm the reminder changes.');
      if ('cancelled' in input && typeof input.cancelled !== 'boolean') throw failure('invalid', 'Confirm whether this reminder should be cancelled.');
      const reminder = find(state, 'reminders', recordId);
      if ('title' in input) reminder.title = text(input.title, 'reminder title', 160);
      if ('when' in input) { reminder.when = instant(input.when); if (!reminder.when) throw failure('invalid', 'Choose a reminder time.'); }
      if ('timeZone' in input) reminder.timeZone = zone(input.timeZone);
      if ('deliveryPolicy' in input) {
        if (input.deliveryPolicy === null) delete reminder.deliveryPolicy;
        else reminder.deliveryPolicy = validateDeliveryPolicy(input.deliveryPolicy);
      }
      reminder.revision = (reminder.revision || 0) + 1;
      reminder.intentVersion = (reminder.intentVersion || 0) + 1;
      const expiresAt = reminder.deliveryPolicy ? deliveryWindow(reminder.when, reminder.deliveryPolicy).expiresAt : reminder.when;
      reminder.status = input.cancelled ? 'cancel-pending' : Date.parse(expiresAt) <= Date.parse(now()) ? 'expired' : 'saved';
      uniqueReminder(state, reminder, reminder.id);
    });
  }
  const reminderStorage = {
    async list() {
      await load(); if (!loaded || !['ready', 'session'].includes(status)) throw failure('unavailable', 'Reminder storage is unavailable.');
      return clone(data.reminders);
    },
    async get(recordId) {
      await load(); if (!loaded || !['ready', 'session'].includes(status)) throw failure('unavailable', 'Reminder storage is unavailable.');
      return clone(data.reminders.find((record) => record.id === recordId) || null);
    },
    async update(recordId, patch, { expectedRevision } = {}) {
      try {
        await mutate((state) => {
          const reminder = find(state, 'reminders', recordId);
          if ((reminder.revision || 0) !== expectedRevision) throw failure('stale', 'The reminder changed.');
          if (Object.keys(patch).some((key) => !['status', 'platformId'].includes(key))) throw failure('invalid', 'Unsupported reminder update.');
          Object.assign(reminder, patch, { revision: (reminder.revision || 0) + 1 });
        });
        return true;
      } catch (reason) { if (['stale', 'missing'].includes(reason.code)) return false; throw reason; }
    },
  };
  function deleteRecord(kind, recordId) {
    return mutate((state) => {
      if (!COLLECTIONS.includes(kind)) throw failure('invalid', 'Choose a saved record.');
      find(state, kind, recordId);
      if (kind === 'reminders') { const reminder = find(state, kind, recordId); reminder.status = 'cancel-pending'; reminder.revision = (reminder.revision || 0) + 1; reminder.intentVersion = (reminder.intentVersion || 0) + 1; return; }
      state[kind] = state[kind].filter((record) => record.id !== recordId);
      if (kind === 'threads') for (const collection of COLLECTIONS.filter((name) => name !== 'threads')) for (const record of state[collection]) if (record.threadId === recordId) record.threadId = null;
      if (kind === 'visits') for (const collection of ['questions', 'notes', 'documents', 'medications', 'reminders', 'medicationReports']) for (const record of state[collection]) if (record.visitId === recordId) {
        record.visitId = null;
        if (collection === 'reminders') { record.status = 'cancel-pending'; record.revision = (record.revision || 0) + 1; record.intentVersion = (record.intentVersion || 0) + 1; }
      }
      if (kind === 'medications') {
        state.medicationReports = state.medicationReports.filter((record) => record.medicationId !== recordId);
        for (const reminder of state.reminders.filter((record) => record.medicationId === recordId)) { reminder.status = 'cancel-pending'; reminder.revision = (reminder.revision || 0) + 1; reminder.intentVersion = (reminder.intentVersion || 0) + 1; }
      }
    });
  }
  const clear = () => mutate((state) => {
    const pending = state.reminders.filter((record) => !['cancelled', 'expired'].includes(record.status)).map((record) => ({ ...record, title: 'Removed reminder', threadId: null, visitId: null, medicationId: null, revision: (record.revision || 0) + 1, intentVersion: (record.intentVersion || 0) + 1, status: 'cancel-pending' }));
    for (const kind of COLLECTIONS) state[kind] = kind === 'reminders' ? pending : [];
  });
  return { load, snapshot, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, close: () => queue.then(() => adapter.close?.()), createThread, renameThread, createVisit, confirmVisit: createVisit, updateVisit, addQuestion, confirmQuestion, importLegacy, toggleQuestion, addNote, saveDocument, saveMedication, updateMedication, reportMedication, updateMedicationReport, saveReminder, updateReminder, reminderStorage, deleteRecord, clear };
}

module.exports = { createWorkspace, validateWorkspace, emptyWorkspace: empty, workspaceVersion: VERSION, MAX_WORKSPACE_BYTES };
