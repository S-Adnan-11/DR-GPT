# Durable admission metadata

`src/assistant/admissionSqlite.cjs` implements the atomic `transact` interface used by admission. It is server code, excluded from the application. It has no provider, account, credential lookup, HTTP listener or deployment. Supplying this store does not enable inference or establish free allowance, data permission or model qualification.

Use the pinned Node runtime. The [Node 26.13 SQLite API](https://nodejs.org/download/release/v26.13.0/docs/api/sqlite.html) supplies the synchronous `Database` class, bound statements and a bounded busy timeout. The API remains a release candidate. This adapter uses a local SQLite file with rollback journaling and `synchronous=FULL`. [SQLite transactions](https://www.sqlite.org/lang_transaction.html) serialize writers through `BEGIN IMMEDIATE`.

## Provisioning and recovery

`initializeAdmissionLedger({ directory, ledgerId, initialState })` is a separate, explicit provisioning operation. It requires a complete, non-null, validated admission snapshot. Before provisioning an operational ledger, reconcile every earlier reservation and attempt; an empty snapshot is appropriate only when that reconciliation establishes no prior attempts. Initialization is never called by `openAdmissionStore` or the gateway.

Initialization exclusively creates a new directory and refuses even an empty existing directory. Partial provisioning files remain available for recovery after failure. There is no overwrite, force, reset or window rollover option. Keep the expected `ledgerId` in protected configuration independently of the database. A different allowance window cannot create another lifetime through this adapter.

`openAdmissionStore({ directory, ledgerId })` requires an existing absolute local directory, the expected identifier and the fixed `admission-v1.sqlite` file. It performs a read-only integrity/schema/identity check before opening for writes. SQLite URI `mode=rw` prevents accidental file creation if a file disappears between checks. Missing, empty, corrupt, unexpected-schema or mismatched ledgers require recovery. Permission and lock failures report unavailable. Errors omit native bodies and paths. No failed check replaces the database or creates a fresh allowance ledger.

Recovery must preserve the failed file and reconcile its exact attempt history before any separate repair. Do not copy an old empty snapshot over a current ledger, clear unresolved reservations, change its identity to evade a limit or assume that a missing file means no calls occurred. An uncertain dispatch remains fully charged and active. Admission rejects a new coordinator while old reservations remain active.

## Transactions and contents

The storage envelope contains a format version, ledger identity and one admission-state snapshot. The admission/gateway schemas are unchanged. Only reservation/fixture/manifest/model identifiers, times, status, unit budgets/charges, coordinator identity and halt state are admitted. Unknown fields, accessors, invalid records, duplicate identifiers and ambiguous JSON are rejected. There are at most 200 reservations and 256 KiB of payload; the file and journal have separate size bounds. No questions, excerpts, answers, tokens or authorization bodies belong here.

Each transaction acquires the writer lock, reads and validates the current state, runs the admission callback, validates its result, writes with bound parameters, verifies readback and commits. Reservation identities and original budgets are append-only; existing entries cannot be removed or reordered. The allowance window cannot change and a critical halt cannot be cleared. Settlement updates preserve the existing admission rules. SQLite lock waiting is bounded to 250 ms with no application retry.

`transact` returns a promise but accepts only synchronous callbacks. Existing admission callbacks satisfy this restriction. Async callbacks are rejected without committing; do provider work after a reservation is durably acknowledged. Exceptions or invalid results roll back. An ambiguous acknowledgement must be reconciled using the saved state rather than dispatching again. `inspect()` returns a promise containing a validated metadata snapshot. `close()` rejects new work, waits for already accepted operations and is idempotent.

## Filesystem boundary

Use a private, operator-controlled local directory with appropriate OS access controls and normal SQLite file-lock support. Relative/URI/UNC caller paths, directory links, hard-linked database files, unexpected WAL sidecars and changed file identities are rejected. Path ancestry and file identity are rechecked before writes and commit acknowledgement. These checks do not defend against a privileged process, malicious code running as the same OS user, filesystem rollback or every path-replacement race. Network filesystems and shared writable directories are not qualified. This metadata database is not an encrypted health-record store.

## Verification

```sh
node --test tests/guest-assistant-gateway.test.cjs tests/guest-assistant-ledger.test.cjs
```

The tests use only disposable fictional ledgers. They exercise actual separate-process writer races, abrupt exit after a committed reservation, conservative restart behavior, the lifetime cap, lock contention, rollback, corruption/schema/missing-file handling, path aliases and concurrent close. They do not initialize an operational account ledger, call a provider or establish a hosted service's filesystem/security configuration.
