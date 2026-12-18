# Local conversation contract

`src/guest/care/conversation.js` provides a provider-independent conversation controller. The default adapter is a deterministic fictional example. It does not make network requests, retain conversation history outside memory, schedule reminders or change saved records. Keep the existing exact-excerpt evaluator as a separate regression layer.

```js
const { createConversation } = require('../src/guest/care/conversation');
const conversation = createConversation({ catalog });
const unsubscribe = conversation.subscribe(render);
await conversation.send('What should I bring to an appointment?');
conversation.cancel();
conversation.reset();
unsubscribe();
```

`state()` returns an immutable snapshot:

```js
{
  generation: 1,
  status: 'complete', // idle, pending, complete, unavailable, cancelled
  messages: [{ id, role, text, fictional: true }],
  historyStartIndex: 0,
  context: { guideIds: [], selectedExcerpts: [] },
  error: null
}
```

Final assistant messages also contain `kind`, `sections`, `sources` and `proposals`. Each section has `heading`, `text`, canonical `sourceIds` and submitted `excerptIds`. Source records contain `id`, `guideId`, `revision`, `publisher`, `title`, `url` and `checkedAt`. Links come from the admitted reference corpus, never adapter-supplied URLs. The four answer kinds are `supported`, `clarification`, `insufficient-evidence` and `out-of-scope`. Reviewed emergency routing and streaming are not enabled.

Proposals have only `{ type: 'question', text, guideId? }`. They are drafts for a separate confirmation flow. Rendering a proposal must not save it automatically. No prescription, notification, call, booking, message or export action is admitted.

## Selected context

Call `setContext` with the complete visible selection before sending:

```js
conversation.setContext({
  guideIds: ['test-questions'],
  selectedExcerpts: [{
    id: 'fictional-document-1',
    kind: 'document', // or notes
    reviewed: true,
    text: 'Fictional wording the person reviewed.',
  }],
});
```

The method returns `true` when accepted and `false` on invalid context. Unavailable guides, unreviewed excerpts, duplicate IDs and extra fields are rejected. Show the controller's actual selection after an error. Replacing the selection invalidates pending work. Any accepted change to selected guides or excerpts starts a new request-history boundary: earlier messages stay visible in the temporary transcript but are excluded from subsequent requests. This includes earlier replies that quoted a removed excerpt and user follow-ups that referred to it. `historyStartIndex` identifies that transcript boundary so the UI can explain it. Reapplying an identical selection preserves current follow-up history; rejecting an invalid selection preserves the actual context and its boundary. The controller does not search local records or attach another conversation.

Reviewed document wording remains visibly supplied text. Its section must exactly match the submitted excerpt; a changed number, comparator, unit or range fails validation. The default example asks for clarification rather than interpreting a result. Excerpts do not become independent medical references.

## Admission and final validation

`validateRequest` and `validateResponse` return `{ ok: true, request|answer }` or `{ ok: false, error }`. Errors contain recovery text without adapter exception details. Requests contain schema/request/task/locale/policy/corpus/generation identifiers, a question, at most eight previous user/assistant messages and explicit context. Client system/tool roles and arbitrary authority/destination fields are rejected. History is untrusted text, not a medical source.

Limits are 64 KiB per request, 4,000 Unicode characters for a question, 16,000 across at most four reviewed excerpts, four selected guides and at most four retrieved passages. A temporary session holds at most 48 messages; reaching that limit asks the person to start a new conversation without silently discarding earlier messages. Only the newest eight messages after the current context boundary enter the next request. The UI must describe that recent-context window rather than imply that all earlier text is sent. Final replies are bounded to 32 KiB, 8,192 characters, eight sections and three question proposals. These byte/character limits do not establish the model's 4,096-input/1,024-output token budget. A connected gateway must add compatible exact token accounting, server-owned retrieval, authentication/admission, atomic usage reservations and provider deadlines before dispatch. No remote transport is included here.

An optional local `adapter(request, { references, signal })` receives a frozen request and canonical reference snapshot. It must return a matching final envelope. Partial output, stale versions/generations, unknown citations, changed document facts, arbitrary URLs/HTML and unsupported actions fail closed. Runtime shape/citation validation does not establish semantic medical correctness for an adapter's explanatory text. A future model needs its own held-out evaluation and qualified review.

Each send, context edit, cancellation and reset advances the generation. The 25-second client deadline limits waiting. Cancellation resolves pending controller calls immediately and signals the adapter; it cannot prove upstream computation stopped. A late reply cannot append to a new generation or revive cleared context. There is no automatic retry or fallback provider. Call `cancel()` on navigation or unsent input edits; call `reset()` when abandoning the temporary conversation.

## Reference coverage

The local text admission manifest uses the exact existing source-checked visit, test, follow-up, nutrition and exercise revisions when present in the supplied catalog. Changed bodies, sources, review metadata or duplicate IDs exclude a record. The corpus revision includes the canonical source-content SHA-256; a contract test requires deliberate revision updates when those inputs change. Text admission is distinct from image clearance and public bundle selection. The fixture corpus is deliberately small; it is not the complete conversational reference collection.

The example supports natural wording and follow-ups through bounded topic/lexical selection. Unsupported definitions and clinical tasks receive limits or clarification. Its matching rules are not a clinical classifier, a qualified emergency policy or a live model. Preserve these distinctions in the UI and verification results.

Run the meaningful contract tests with the pinned Node version:

```sh
node --test tests/guest-conversation.test.cjs
```

The tests cover immutable selected context, source admission, numeric-text integrity, request/response limits, forged citations/actions, cancellation races, deadlines and isolated temporary conversations. They do not establish Android storage/encryption, native navigation or model quality.
