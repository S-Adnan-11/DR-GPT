# Assistant gateway boundary

The provider-independent gateway lives in `src/assistant`. It is server code and is not imported by the application. It has no HTTP listener, hosted deployment, provider SDK, credential lookup or network implementation.

`createAssistantGateway` supports disabled, local-fixture and synthetic-qualification modes. Client requests can use only the deterministic local fixture. Client flags cannot enable inference. Qualification accepts a canonical fixture ID and a unique request ID; the request body comes from an immutable, hash-checked manifest. Keep qualification manifests and their outputs private.

Before qualification, supply protected server configuration with current DR. GPT account/free-allowance evidence, a qualified model adapter, exact compatible input/output token accounting and model-unit accounting. The flags in this interface describe a configuration that must be established separately; they are not evidence of provider entitlement, privacy clearance or model quality. No actual provider is enabled by the checked-in defaults or tests.

The server resolves eligible references, builds the provider payload and checks the final response against the conversation contract. Limits are 4,096 input tokens and 1,024 output tokens. Citation/action schemas cannot establish semantic medical correctness. A separate held-out evaluation and appropriate clinical review remain necessary.

Admission requires atomic transactions. The included memory store is for deterministic tests/local development; a connected service must provide durable atomic storage and test crash/restart behavior. The ledger contains reservation identifiers, canonical fixture/manifest/model identifiers, times, status and usage units. It contains no question, excerpt, answer or authorization body.

A coordinator restart with unresolved reservations requires explicit ledger recovery. Starting another runner does not reset charges or adopt an old in-flight request. Unknown storage error codes are replaced with a fixed recovery status.

Reservations enforce 200 lifetime attempts, 50 per UTC day, five per minute, two concurrent requests and a 20% reserve of the verified remaining free units. The same ledger/window survives runner restarts. An unknown dispatch stays charged and occupies concurrency until reconciled. A duplicate request ID cannot dispatch again. There is no automatic retry, provider fallback or personal-response cache.

Provider waiting is bounded to 15 seconds and the full gateway call to 20 seconds; the client contract allows 25 seconds. Cancellation and timeout discard late answers. A late completed provider result may reconcile status/verified usage without storing its body. Cancellation does not establish that upstream computation stopped. A critical qualification review result halts further admission in the same durable ledger.

Late outputs still receive bounded structural and configured safety review. The review callback receives the raw response and a separately validated answer when available; invalid raw output is untrusted data. This callback is a qualification hook, not clinical certification. A critical result or failed review quarantines the current runner before durable settlement. If settlement fails, the unresolved reservation prevents a new coordinator from continuing without recovery. No durable halt is claimed until the transaction succeeds. Successful replies are labelled `synthetic-result`.

Run the deterministic boundary checks with the pinned Node runtime:

```sh
node --test tests/guest-assistant-gateway.test.cjs
```

These checks use synthetic accounting/provider adapters. They establish admission and failure behavior, not live model performance, exact tokenization for an unselected model, or a deployed service.
