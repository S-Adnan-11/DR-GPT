const LIMITS = Object.freeze({ bytes: 10 * 1024 * 1024, pages: 10, pixels: 4 * 1000 * 1000, characters: 16000 });
const TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf']);
const clone = (value) => JSON.parse(JSON.stringify(value));
const fail = (code, message) => Object.assign(new Error(message), { code });

function reviewText(text) {
  if (typeof text !== 'string' || !text.trim() || Array.from(text).length > LIMITS.characters || text.includes('\u0000')) throw fail('invalid-text', 'Choose a non-empty excerpt of up to 16,000 characters.');
  const checks = [];
  if (/\d/.test(text)) checks.push('Check every number, decimal, comparator, unit and printed reference range against the original.');
  if (/\b(name|patient|date of birth|dob|address|hospital number|record number)\b|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(text)) checks.push('Possible identifiers appear in this text. Remove any you do not want to include. This check can miss identifiers.');
  if (!checks.length) checks.push('Check the wording and remove anything you do not want to include.');
  return { text, checks, reviewed: false, originalRetained: false };
}

function createDocumentReview({ platform, id = () => `excerpt-${Date.now().toString(36)}`, maximumMs = 20000 } = {}) {
  let generation = 0, controller, state = { status: 'empty', text: '', checks: [], reviewed: false, selectedText: '', error: null }, timer;
  const listeners = new Set();
  const snapshot = () => clone(state);
  const publish = () => { const value = snapshot(); for (const listener of listeners) { try { listener(value); } catch {} } return value; };
  function invalidate() { generation += 1; controller?.abort(); clearTimeout(timer); }
  function setText(text) {
    invalidate();
    try { state = { status: 'review', ...reviewText(text), selectedText: '', error: null }; }
    catch (error) { state = { status: 'error', text: '', checks: [], reviewed: false, selectedText: '', error: error.message }; }
    return publish();
  }
  function confirm(selectedText) {
    const selected = reviewText(selectedText).text;
    if (state.status !== 'review' || !state.text.includes(selected)) throw fail('review-required', 'Select text from the current reviewed document.');
    state = { ...state, reviewed: true, selectedText: selected, excerptId: id() }; return publish();
  }
  function excerpt() {
    if (!state.reviewed || !state.selectedText) throw fail('review-required', 'Review and select the text before continuing.');
    return { id: state.excerptId, text: state.selectedText, kind: 'document', reviewed: true };
  }
  async function importFile(file) {
    invalidate(); const token = generation;
    if (!file || !TYPES.has(file.type) || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > LIMITS.bytes || typeof file.uri !== 'string' || !/^(?:file|content):\/\//.test(file.uri)) {
      state = { status: 'error', text: '', checks: [], reviewed: false, selectedText: '', error: 'Choose a local JPEG, PNG or PDF up to 10 MiB.' }; return publish();
    }
    if (!platform?.capabilities?.offlineOCR || (file.type === 'application/pdf' && !platform.capabilities.isolatedPDF)) {
      state = { status: 'unavailable', text: '', checks: [], reviewed: false, selectedText: '', error: 'Local document extraction is unavailable in this build. You can review pasted fictional text.' }; return publish();
    }
    controller = new AbortController(); const signal = controller.signal;
    state = { status: 'extracting', text: '', checks: [], reviewed: false, selectedText: '', error: null }; publish();
    if (token !== generation || signal.aborted) return snapshot();
    const activeController = controller;
    let abortListener;
    const interrupted = new Promise((_, reject) => {
      abortListener = () => reject(signal.reason?.code ? signal.reason : fail('cancelled', 'Extraction cancelled.'));
      if (signal.aborted) abortListener();
      else signal.addEventListener('abort', abortListener, { once: true });
      timer = setTimeout(() => activeController.abort(fail('timeout', 'Extraction took too long. Try one clear page or paste the text.')), maximumMs);
    });
    let handle;
    const work = (async () => {
      try {
        handle = await platform.open(file, { signal, maximumBytes: LIMITS.bytes, backup: false });
        if (signal.aborted || token !== generation) return;
        const info = await platform.inspect(handle, { signal });
        if (signal.aborted || token !== generation) return;
        if (info.type !== file.type || info.encrypted || !Number.isSafeInteger(info.pages) || info.pages < 1 || info.pages > LIMITS.pages) throw fail('unsupported', 'This document type, encryption or page count is unsupported.');
        const pages = [];
        for (let page = 0; page < info.pages; page += 1) {
          if (signal.aborted || token !== generation) return;
          const rendered = await platform.render(handle, page, { signal, maximumPixels: LIMITS.pixels, isolated: file.type === 'application/pdf' });
          try {
            if (signal.aborted || token !== generation) return;
            if (!Number.isSafeInteger(rendered.width) || !Number.isSafeInteger(rendered.height) || rendered.width < 1 || rendered.height < 1 || rendered.width * rendered.height > LIMITS.pixels) throw fail('limit', 'This page is too large to process safely.');
            const text = await platform.recognize(rendered, { signal, bundledModel: true });
            if (typeof text !== 'string') throw fail('unreadable', 'No readable text was returned.');
            pages.push(text);
            if (Array.from(pages.join('\n\n')).length > LIMITS.characters) throw fail('limit', 'Choose fewer pages or a smaller excerpt.');
          } finally { await platform.closePage(rendered); }
        }
        if (signal.aborted || token !== generation) return;
        return reviewText(pages.join('\n\n'));
      } finally { if (handle) await platform.remove(handle); }
    })();
    // The adapter must honour cancellation and close its isolated worker. A late result is never adopted.
    try {
      const result = await Promise.race([work, interrupted]);
      if (token !== generation || signal.aborted || !result) return snapshot();
      state = { status: 'review', ...result, selectedText: '', error: null };
    } catch (error) {
      if (token !== generation) return snapshot();
      const messages = { unsupported: 'This document type, encryption or page count is unsupported.', limit: 'Choose fewer pages or a smaller excerpt.', timeout: 'Extraction took too long. Try one clear page or paste the text.', 'invalid-text': 'No usable text was found. Try a clearer page or paste the text.' };
      state = { status: 'error', text: '', checks: [], reviewed: false, selectedText: '', error: Object.prototype.hasOwnProperty.call(messages, error?.code) ? messages[error.code] : 'This document could not be read. Try a clearer page or paste the text.' };
    } finally { signal.removeEventListener('abort', abortListener); if (token === generation) clearTimeout(timer); }
    return publish();
  }
  return { state: snapshot, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, setText, confirm, excerpt, importFile,
    cancel() { invalidate(); state = { status: 'cancelled', text: '', checks: [], reviewed: false, selectedText: '', error: null }; return publish(); } };
}

module.exports = { createDocumentReview, reviewText, DOCUMENT_LIMITS: LIMITS };
