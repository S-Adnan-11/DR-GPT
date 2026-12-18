const test = require('node:test'), assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createEncryptedWorkspace, KEY_NAME } = require('../src/platform/encryptedWorkspace');
const key = 'ab'.repeat(32);
const validate = (value) => value?.schemaVersion === 1 && Array.isArray(value.threads);
const snapshot = (title) => ({ schemaVersion: 1, mode: 'fictional', threads: [{ id: 'thread-1', title }] });

function fixture(options = {}) {
  const sql = new DatabaseSync(':memory:'), writes = [], keys = new Map(options.keyMissing ? [] : [[KEY_NAME, key]]);
  let failedReadback = false, writeFailure = false, opens = 0, closed = 0;
  const db = {
    async getFirstAsync(statement, ...params) {
      if (statement === 'PRAGMA cipher_version') return options.cipher === false ? undefined : { cipher_version: 'fixture-only' };
      if (statement.includes('sqlite_master') && options.wrongKey) throw new Error('native detail that must stay private');
      if (failedReadback && statement.includes('SELECT payload')) return { payload: '{}' };
      return sql.prepare(statement).get(...params);
    },
    async execAsync(statement) { sql.exec(statement); },
    async runAsync(statement, ...params) {
      writes.push({ statement, params });
      if (writeFailure) throw new Error('SQL including sensitive text');
      return sql.prepare(statement).run(...params);
    },
    async withTransactionAsync(work) {
      sql.exec('BEGIN');
      try { await work(); sql.exec('COMMIT'); } catch (failure) { sql.exec('ROLLBACK'); throw failure; }
    },
    async closeAsync() { closed++; sql.close(); },
  };
  const storage = createEncryptedWorkspace({
    sqlite: { openDatabaseAsync: async () => { opens++; return db; } },
    keys: { get: async (name) => keys.get(name), set: async (name, value) => { keys.set(name, value); } },
    databaseExists: async () => !!options.exists,
    randomKey: async () => key, validate, dataMode: options.dataMode || 'synthetic',
  });
  return { storage, writes, keys, sql, counts: () => ({ opens, closed }), setFailedReadback: (value) => { failedReadback = value; }, setWriteFailure: (value) => { writeFailure = value; } };
}

test('ordinary SQLite cannot accept an encrypted workspace write', async () => {
  const f = fixture({ cipher: false });
  await assert.rejects(f.storage.commit(snapshot('fictional question')), { code: 'encryption-unavailable' });
  assert.equal(f.writes.length, 0); assert.equal(f.counts().closed, 1);
});

test('an existing database with a lost key is preserved without opening or generating a replacement', async () => {
  const f = fixture({ exists: true, keyMissing: true });
  await assert.rejects(f.storage.load(), { code: 'key-missing' });
  assert.equal(f.counts().opens, 0); assert.equal(f.keys.size, 0);
});

test('disabled data mode rejects persistence before protected storage access', async () => {
  const f = fixture({ dataMode: 'disabled' });
  await assert.rejects(f.storage.commit(snapshot('fictional')), { code: 'data-mode-disabled' });
  assert.equal(f.counts().opens, 0); assert.equal(f.writes.length, 0);
});

test('a wrong key closes the connection and returns a body-free recovery error', async () => {
  const f = fixture({ wrongKey: true });
  await assert.rejects(f.storage.load(), (failure) => failure.code === 'storage-unavailable' && !failure.message.includes('native detail'));
  assert.equal(f.counts().closed, 1); assert.equal(f.writes.length, 0);
});

test('accepted snapshots are parameter-bound, serialized, read back and isolated from later edits', async () => {
  const f = fixture({ keyMissing: true }), first = snapshot("fictional'); DROP TABLE workspace; --");
  const one = f.storage.commit(first); first.threads[0].title = 'mutated later';
  const two = f.storage.commit(snapshot('second'));
  assert.equal((await one).threads[0].title, "fictional'); DROP TABLE workspace; --");
  await two;
  assert.equal((await f.storage.load()).threads[0].title, 'second');
  assert.equal(f.keys.get(KEY_NAME), key); assert.equal(f.counts().opens, 1);
  assert.ok(f.writes.every(({ statement }) => !statement.includes('fictional')));
  await f.storage.close();
});

test('failed write or readback rolls back and later queued changes can recover', async () => {
  const f = fixture(); await f.storage.commit(snapshot('original'));
  f.setWriteFailure(true);
  await assert.rejects(f.storage.commit(snapshot('failed')), { code: 'write-failed' });
  f.setWriteFailure(false); assert.equal((await f.storage.load()).threads[0].title, 'original');
  f.setFailedReadback(true);
  await assert.rejects(f.storage.commit(snapshot('bad readback')), { code: 'write-readback-failed' });
  f.setFailedReadback(false); assert.equal((await f.storage.load()).threads[0].title, 'original');
  await f.storage.commit(snapshot('recovered')); assert.equal((await f.storage.load()).threads[0].title, 'recovered');
  await f.storage.close();
});

test('invalid, oversized and future-schema snapshots never enter SQL', async () => {
  const f = fixture();
  await assert.rejects(f.storage.commit({ schemaVersion: 2, mode: 'fictional', threads: [] }), { code: 'snapshot-invalid' });
  await assert.rejects(f.storage.commit(snapshot('x'.repeat(1024 * 1024))), { code: 'snapshot-too-large' });
  assert.equal(f.counts().opens, 0); assert.equal(f.writes.length, 0);
});

test('import is transactional and idempotent and never replaces an accepted workspace', async () => {
  const f = fixture();
  assert.equal(f.storage.encryptionVerified, false);
  assert.equal(await f.storage.importSnapshotIfEmpty(snapshot('legacy fictional plan')), true);
  assert.equal(f.storage.encryptionVerified, true);
  assert.equal(await f.storage.importSnapshotIfEmpty(snapshot('replacement')), false);
  assert.equal((await f.storage.load()).threads[0].title, 'legacy fictional plan');
  await f.storage.close(); assert.equal(f.storage.encryptionVerified, false);
});

test('personal-mode snapshots remain disabled even with an available cipher', async () => {
  const f = fixture();
  await assert.rejects(f.storage.commit({ ...snapshot('not permitted'), mode: 'personal' }), { code: 'data-mode-disabled' });
  assert.equal(f.counts().opens, 0);
});

test('a newer database version is left intact and no migration writes occur', async () => {
  const f = fixture(); f.sql.exec('PRAGMA user_version = 2');
  await assert.rejects(f.storage.load(), { code: 'schema-newer' });
  assert.equal(f.writes.length, 0); assert.equal(f.counts().closed, 1);
});

test('snapshot byte limits cover Unicode without depending on a browser encoding global', async () => {
  const f = fixture();
  await assert.rejects(f.storage.commit(snapshot('🙂'.repeat(270000))), { code: 'snapshot-too-large' });
  assert.equal(f.counts().opens, 0); assert.equal(f.writes.length, 0);
});

test('invalid database schema markers prevent initialization writes', async () => {
  const f = fixture(); f.sql.exec('PRAGMA user_version = -1');
  await assert.rejects(f.storage.load(), { code: 'schema-invalid' });
  assert.equal(f.writes.length, 0); assert.equal(f.counts().closed, 1);
});
