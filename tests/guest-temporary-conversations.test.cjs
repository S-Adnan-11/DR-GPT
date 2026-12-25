const test = require('node:test'), assert = require('node:assert/strict');
const { createTemporaryConversations } = require('../src/guest/care/temporaryConversations');
const { deterministicAdapter } = require('../src/guest/care/conversation');
const catalog = require('../src/catalog/catalog.json');
const turn = () => Promise.resolve();

test('global and thread conversations keep drafts, selected context and follow-ups separate without request identities', async () => {
  const requests = [];
  const sessions = createTemporaryConversations({ catalog, adapter(request, options) { requests.push(request); return deterministicAdapter(request, options); } });
  sessions.setDraft('Global unsent fictional question');
  sessions.conversation().setContext({ guideIds: ['prepare-visit'], selectedExcerpts: [] });
  await sessions.conversation().send('How can I prepare for an appointment?');
  const general = sessions.snapshot();
  sessions.activate('fictional-a');
  assert.equal(sessions.snapshot().draft, ''); assert.equal(sessions.snapshot().chat.messages.length, 0);
  assert.deepEqual(sessions.snapshot().chat.context, { guideIds: [], selectedExcerpts: [] });
  sessions.setDraft('Thread A draft');
  sessions.conversation().setContext({ guideIds: [], selectedExcerpts: [{ id: 'a', kind: 'document', text: 'FICTIONAL A MARKER', reviewed: true }] });
  await sessions.conversation().send('What does this wording mean?');
  const first = sessions.snapshot();
  sessions.activate('fictional-b');
  await sessions.conversation().send('What should I ask about a test?');
  assert.equal(requests[2].history.length, 0);
  assert.deepEqual(requests[2].context, { guideIds: [], selectedExcerpts: [] });
  assert.doesNotMatch(JSON.stringify(requests), /fictional-a|fictional-b|Thread A draft|Global unsent/);
  sessions.activate('fictional-a');
  assert.equal(sessions.snapshot().draft, first.draft); assert.equal(sessions.snapshot().chat, first.chat);
  await sessions.conversation().send('Can you say more?');
  assert.ok(requests[3].history.some((message) => message.text.includes('FICTIONAL A MARKER')));
  assert.ok(requests[3].history.every((message) => !message.text.includes('How can I prepare')));
  sessions.activate();
  assert.equal(sessions.snapshot().draft, general.draft); assert.equal(sessions.snapshot().chat, general.chat);
  sessions.close();
});

test('switching cancels pending replies and stale view handles cannot change the new active session', async () => {
  let release, captured, signal;
  const sessions = createTemporaryConversations({ catalog, adapter(request, options) { captured = [request, options]; signal = options.signal; return new Promise((resolve) => { release = resolve; }); } });
  sessions.activate('a'); const old = sessions.conversation();
  const pending = old.send('What should I ask about a test?'); await turn();
  assert.equal(old.state().status, 'pending');
  sessions.activate('b');
  assert.equal(signal.aborted, true); assert.equal(old.state().status, 'cancelled');
  assert.equal(old.setDraft('stale callback'), false); assert.equal(old.setContext({ guideIds: ['prepare-visit'], selectedExcerpts: [] }), false);
  await assert.rejects(old.send('late question'), { code: 'conversation-inactive' });
  release(deterministicAdapter(...captured)); await pending; await turn();
  assert.equal(sessions.snapshot().chat.messages.length, 0); assert.equal(sessions.snapshot().draft, '');
  sessions.activate('a'); assert.equal(sessions.snapshot().chat.messages.length, 1);
  assert.equal(sessions.snapshot().chat.messages[0].role, 'user');
  sessions.close();
});

test('capacity rejection preserves the current pending conversation; closing is explicit and frees one slot', async () => {
  let release;
  const sessions = createTemporaryConversations({ catalog, maximumThreadSessions: 1, adapter(request, options) { return new Promise((resolve) => { release = () => resolve(deterministicAdapter(request, options)); }); } });
  sessions.setDraft('General draft'); sessions.activate('a'); sessions.setDraft('A draft');
  const pending = sessions.conversation().send('Help me get ready for a visit.'); await turn();
  const before = sessions.snapshot();
  assert.throws(() => sessions.activate('b'), { code: 'conversation-capacity' });
  assert.equal(sessions.snapshot().chat, before.chat); assert.equal(sessions.snapshot().draft, before.draft);
  assert.equal(sessions.snapshot().chat.status, 'pending');
  const discarded = sessions.conversation(); sessions.closeCurrent();
  assert.equal(sessions.snapshot().threadId, null); assert.equal(sessions.snapshot().draft, 'General draft');
  assert.equal(discarded.state().messages.length, 0); assert.equal(sessions.snapshot().threadSessionCount, 0);
  release(); await pending;
  sessions.activate('b'); assert.equal(sessions.snapshot().chat.messages.length, 0);
  sessions.close();
});

test('thread deletion retires its text and pending work while preserving other sessions and global context', async () => {
  const sessions = createTemporaryConversations({ catalog });
  sessions.setDraft('general'); sessions.activate('a'); sessions.setDraft('a');
  sessions.conversation().setContext({ guideIds: ['prepare-visit'], selectedExcerpts: [] });
  await sessions.conversation().send('How can I prepare for a visit?'); const removed = sessions.conversation();
  sessions.activate('b'); sessions.setDraft('b'); sessions.retainThreads(['b']);
  assert.equal(sessions.snapshot().threadId, 'b'); assert.equal(sessions.snapshot().draft, 'b');
  assert.equal(removed.state().messages.length, 0); assert.deepEqual(removed.state().context, { guideIds: [], selectedExcerpts: [] });
  assert.equal(removed.setDraft('revive'), false);
  sessions.retainThreads([]); assert.equal(sessions.snapshot().threadId, null); assert.equal(sessions.snapshot().draft, 'general');
  sessions.activate('a'); assert.equal(sessions.snapshot().chat.messages.length, 0); assert.equal(sessions.snapshot().draft, '');
  sessions.close();
});

test('clear all and a new process leave no temporary transcript, context or draft; retired callbacks stay inert', async () => {
  const sessions = createTemporaryConversations({ catalog });
  sessions.setDraft('global'); sessions.activate('a'); sessions.setDraft('a');
  await sessions.conversation().send('What should I ask about a test?'); const old = sessions.conversation();
  sessions.resetAll();
  assert.equal(sessions.snapshot().threadId, null); assert.equal(sessions.snapshot().draft, ''); assert.equal(sessions.snapshot().threadSessionCount, 0);
  assert.equal(sessions.snapshot().chat.messages.length, 0); assert.equal(old.state().messages.length, 0);
  assert.equal(old.setContext({ guideIds: ['prepare-visit'], selectedExcerpts: [] }), false);
  sessions.activate('a'); assert.equal(sessions.snapshot().chat.messages.length, 0);
  sessions.close(); assert.throws(() => sessions.activate(), { code: 'conversation-inactive' });
  const restarted = createTemporaryConversations({ catalog }); assert.equal(restarted.snapshot().threadSessionCount, 0); assert.equal(restarted.snapshot().draft, ''); restarted.close();
});

test('malformed scope, draft and retained-thread inputs fail without changing current content', () => {
  const sessions = createTemporaryConversations({ catalog }); sessions.setDraft('keep');
  for (const id of ['', '../a', 'x'.repeat(101), {}, 1]) assert.throws(() => sessions.activate(id));
  for (const ids of [null, ['a', 'a'], ['../a']]) assert.throws(() => sessions.retainThreads(ids));
  assert.throws(() => sessions.setDraft('x'.repeat(4001))); assert.throws(() => sessions.setDraft({}));
  assert.equal(sessions.snapshot().draft, 'keep'); assert.equal(sessions.snapshot().threadSessionCount, 0);
  assert.throws(() => createTemporaryConversations({ catalog, maximumThreadSessions: 9 })); sessions.close();
});

test('returning to a scope cannot reactivate callbacks from an earlier activation, including after Start fresh', async () => {
  const discarded = [], sessions = createTemporaryConversations({ catalog, onDiscardSession: (key) => discarded.push(key) });
  sessions.activate('a'); const old = sessions.conversation(), key = sessions.snapshot().sessionKey;
  sessions.activate('a'); assert.equal(sessions.conversation(), old);
  sessions.activate('b'); sessions.activate('a'); const current = sessions.conversation();
  assert.notEqual(current, old); assert.equal(old.isActive(), false); assert.equal(current.isActive(), true);
  assert.equal(old.setDraft('stale'), false); await assert.rejects(old.send('stale question'), { code: 'conversation-inactive' });
  assert.equal(sessions.snapshot().sessionKey, key);
  current.reset(); assert.equal(current.isActive(), false); assert.equal(current.setDraft('stale reset'), false);
  assert.notEqual(sessions.snapshot().sessionKey, key); assert.deepEqual(discarded, [key]);
  const freshKey = sessions.snapshot().sessionKey; sessions.closeCurrent(); assert.ok(discarded.includes(freshKey));
  sessions.close(); assert.equal(new Set(discarded).size, discarded.length);
});
