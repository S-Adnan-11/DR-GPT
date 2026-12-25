const { createConversation } = require('./conversation');

const MAXIMUM_THREAD_SESSIONS = 8;
const threadIdentifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const unavailable = () => Object.assign(new Error('This temporary conversation is no longer active.'), { code: 'conversation-inactive' });
let sessionSequence = 0;

// Every session is memory-only. Thread identities select a local session; they
// never become conversation request fields or implicitly attach saved records.
function createTemporaryConversations({ catalog, adapter, maximumThreadSessions = MAXIMUM_THREAD_SESSIONS, onDiscardSession } = {}) {
  if (!Number.isInteger(maximumThreadSessions) || maximumThreadSessions < 1 || maximumThreadSessions > MAXIMUM_THREAD_SESSIONS) throw new TypeError('Invalid temporary conversation limit.');
  if (onDiscardSession !== undefined && typeof onDiscardSession !== 'function') throw new TypeError('Invalid temporary draft cleanup.');
  const entries = new Map(), listeners = new Set();
  let active, closed = false, activation = 0;
  const live = (entry, lease = activation) => !closed && entry.alive && active === entry && lease === activation;
  function discardDrafts(entry) {
    try { onDiscardSession?.(entry.sessionKey); } catch { /* Cleanup cannot re-admit a retired request. */ }
  }
  function snapshot() {
    if (closed) throw unavailable();
    return Object.freeze({ threadId: active.threadId, sessionKey: active.sessionKey, draft: active.draft, chat: active.conversation.state(), threadSessionCount: entries.size - 1 });
  }
  function publish() {
    const value = snapshot();
    listeners.forEach((listener) => { try { listener(value); } catch { /* View errors cannot admit a request. */ } });
    return value;
  }
  function create(threadId) {
    const conversation = createConversation({ catalog, ...(adapter ? { adapter } : {}) });
    const entry = { threadId, conversation, sessionKey: `temporary-${++sessionSequence}`, draft: '', alive: true };
    entry.unsubscribe = conversation.subscribe(() => { if (live(entry)) publish(); });
    entries.set(threadId, entry);
    return entry;
  }
  function facade(entry) {
    const conversation = entry.conversation, lease = activation;
    if (entry.facade && entry.facadeLease === lease) return entry.facade;
    entry.facadeLease = lease;
    entry.facade = Object.freeze({
      state: () => conversation.state(),
      isActive: () => live(entry, lease),
      subscribe(listener) {
        if (typeof listener !== 'function') throw new TypeError('A conversation listener is required.');
        return conversation.subscribe((value) => { if (live(entry, lease)) listener(value); });
      },
      send: (...args) => live(entry, lease) ? conversation.send(...args) : Promise.reject(unavailable()),
      setContext: (...args) => live(entry, lease) ? conversation.setContext(...args) : false,
      cancel: () => live(entry, lease) ? conversation.cancel() : conversation.state(),
      reset() {
        if (!live(entry, lease)) return conversation.state();
        discardDrafts(entry);
        entry.sessionKey = `temporary-${++sessionSequence}`;
        entry.draft = '';
        activation++;
        return conversation.reset();
      },
      setDraft(text) {
        if (!live(entry, lease)) return false;
        if (typeof text !== 'string' || text.length > 4000) throw new TypeError('Write a question using up to 4,000 characters.');
        entry.draft = text;
        publish();
        return true;
      },
    });
    return entry.facade;
  }
  function retire(entry) {
    entry.alive = false;
    entry.unsubscribe();
    entry.draft = '';
    entry.conversation.reset(); // Cancels the operation and removes retained text.
    entries.delete(entry.threadId);
    discardDrafts(entry);
  }
  function activate(threadId = null) {
    if (closed) throw unavailable();
    if (threadId !== null && !threadIdentifier(threadId)) throw new TypeError('Choose an available care thread.');
    if (threadId === active.threadId) return snapshot();
    let next = entries.get(threadId);
    if (!next) {
      if (threadId !== null && entries.size - 1 >= maximumThreadSessions) throw Object.assign(new Error('Close a temporary thread conversation before opening another. Your other conversations are still here.'), { code: 'conversation-capacity' });
      next = create(threadId);
    }
    if (active.conversation.state().status === 'pending') active.conversation.cancel();
    active = next;
    activation++;
    return publish();
  }
  active = create(null);
  return {
    snapshot,
    conversation: () => facade(active),
    subscribe(listener) {
      if (typeof listener !== 'function' || closed) throw unavailable();
      listeners.add(listener); return () => listeners.delete(listener);
    },
    activate,
    setDraft(text) {
      if (closed) throw unavailable();
      return facade(active).setDraft(text);
    },
    retainThreads(ids) {
      if (closed) throw unavailable();
      if (!Array.isArray(ids) || ids.some((id) => !threadIdentifier(id)) || new Set(ids).size !== ids.length) throw new TypeError('Choose available care threads.');
      const retained = new Set(ids);
      for (const [id, entry] of entries) if (id !== null && !retained.has(id)) retire(entry);
      if (!active.alive) { active = entries.get(null); activation++; }
      return publish();
    },
    resetAll() {
      if (closed) throw unavailable();
      for (const entry of [...entries.values()]) retire(entry);
      active = create(null);
      activation++;
      return publish();
    },
    closeCurrent() {
      if (closed) throw unavailable();
      if (active.threadId === null) { facade(active).reset(); return snapshot(); }
      retire(active);
      active = entries.get(null);
      activation++;
      return publish();
    },
    close() {
      if (closed) return;
      closed = true;
      for (const entry of [...entries.values()]) retire(entry);
      listeners.clear();
    },
  };
}

module.exports = { createTemporaryConversations, MAXIMUM_THREAD_SESSIONS };
