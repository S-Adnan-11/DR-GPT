const DATABASE_NAME = 'drgpt-workspace-v1.db';
const KEY_NAME = 'drgpt.workspace.key.v1';
const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const queues = new WeakMap();
const utf8Length = (text) => {
  let bytes = 0;
  for (const character of text) { const point = character.codePointAt(0); bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4; }
  return bytes;
};

class WorkspaceStorageError extends Error {
  constructor(code) {
    super(code); this.name = 'WorkspaceStorageError'; this.code = code;
  }
}

function createEncryptedWorkspace({ sqlite, keys, databaseExists, randomKey, validate, dataMode = 'disabled' }) {
  let connection = null;
  const serial = (work) => {
    const operation = (queues.get(sqlite) || Promise.resolve()).then(work);
    queues.set(sqlite, operation.catch(() => {}));
    return operation;
  };
  const error = (code) => new WorkspaceStorageError(code);

  async function open() {
    if (dataMode !== 'synthetic') throw error('data-mode-disabled');
    if (typeof validate !== 'function') throw error('validation-unavailable');
    if (connection) return connection;
    let db;
    try {
      // Check existence before opening: opening SQLite can create an empty file.
      const exists = await databaseExists(DATABASE_NAME);
      let key = await keys.get(KEY_NAME);
      if (!key && exists) throw error('key-missing');
      if (!key) {
        key = await randomKey();
        if (!/^[a-f0-9]{64}$/.test(key)) throw error('key-invalid');
        await keys.set(KEY_NAME, key);
        if (await keys.get(KEY_NAME) !== key) throw error('key-readback-failed');
      }
      if (!/^[a-f0-9]{64}$/.test(key)) throw error('key-invalid');
      db = await sqlite.openDatabaseAsync(DATABASE_NAME, { useNewConnection: true });
      const cipher = await db.getFirstAsync('PRAGMA cipher_version');
      if (!cipher || typeof cipher.cipher_version !== 'string' || !cipher.cipher_version.trim()) throw error('encryption-unavailable');
      // PRAGMA cannot bind parameters. Only a fixed-length generated hex key is accepted.
      await db.execAsync(`PRAGMA key = "x'${key}'"`);
      await db.getFirstAsync('SELECT count(*) AS count FROM sqlite_master');
      await db.execAsync('PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;');
      const version = await db.getFirstAsync('PRAGMA user_version');
      if (!Number.isSafeInteger(version?.user_version) || version.user_version < 0) throw error('schema-invalid');
      if (version.user_version > 1) throw error('schema-newer');
      // All access uses this private connection and queue. New connections do not inherit key PRAGMAs.
      await db.withTransactionAsync(async () => {
        await db.execAsync('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id = 1), payload TEXT NOT NULL); PRAGMA user_version = 1;');
      });
      connection = db;
      return db;
    } catch (failure) {
      if (db) await db.closeAsync().catch(() => {});
      if (failure instanceof WorkspaceStorageError) throw failure;
      // Never include a native error body, SQL, a key or a record in an error message.
      throw error('storage-unavailable');
    }
  }

  function encode(snapshot) {
    if (snapshot?.mode !== 'fictional') throw error('data-mode-disabled');
    let json;
    try { if (!validate(snapshot)) throw error('snapshot-invalid'); json = JSON.stringify(snapshot); } catch { throw error('snapshot-invalid'); }
    if (typeof json !== 'string' || json.length > MAX_SNAPSHOT_BYTES || utf8Length(json) > MAX_SNAPSHOT_BYTES) throw error('snapshot-too-large');
    return json;
  }

  async function read(db) {
    let row;
    try { row = await db.getFirstAsync('SELECT payload FROM workspace WHERE id = ?', 1); }
    catch { throw error('storage-unavailable'); }
    if (!row) return null;
    try {
      if (typeof row.payload !== 'string' || row.payload.length > MAX_SNAPSHOT_BYTES || utf8Length(row.payload) > MAX_SNAPSHOT_BYTES) throw error('snapshot-too-large');
      const value = JSON.parse(row.payload);
      if (value?.mode !== 'fictional' || !validate(value)) throw error('snapshot-invalid');
      return value;
    } catch { throw error('snapshot-invalid'); }
  }

  return {
    get encryptionVerified() { return connection !== null; },
    load: () => serial(async () => read(await open())),
    commit: (snapshot) => {
      // Capture the exact accepted snapshot before entering the write queue.
      let payload;
      try { payload = encode(snapshot); } catch (failure) { return Promise.reject(failure); }
      return serial(async () => {
        const db = await open();
        try {
          await db.withTransactionAsync(async () => {
            await db.runAsync('INSERT INTO workspace (id, payload) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload', 1, payload);
            const row = await db.getFirstAsync('SELECT payload FROM workspace WHERE id = ?', 1);
            if (row?.payload !== payload) throw error('write-readback-failed');
          });
          return JSON.parse(payload);
        } catch (failure) {
          if (failure instanceof WorkspaceStorageError) throw failure;
          throw error('write-failed');
        }
      });
    },
    importSnapshotIfEmpty: (snapshot) => {
      let payload;
      try { payload = encode(snapshot); } catch (failure) { return Promise.reject(failure); }
      return serial(async () => {
        const db = await open();
        try {
          let imported = false;
          await db.withTransactionAsync(async () => {
            if (await db.getFirstAsync('SELECT payload FROM workspace WHERE id = ?', 1)) return;
            await db.runAsync('INSERT INTO workspace (id, payload) VALUES (?, ?)', 1, payload);
            const row = await db.getFirstAsync('SELECT payload FROM workspace WHERE id = ?', 1);
            if (row?.payload !== payload) throw error('write-readback-failed');
            imported = true;
          });
          // The caller retains its original legacy input after this verified import.
          return imported;
        } catch (failure) {
          if (failure instanceof WorkspaceStorageError) throw failure;
          throw error('write-failed');
        }
      });
    },
    close: () => serial(async () => {
      if (connection) {
        const db = connection; connection = null;
        try { await db.closeAsync(); } catch { throw error('storage-unavailable'); }
      }
    }),
  };
}

module.exports = { createEncryptedWorkspace, WorkspaceStorageError, DATABASE_NAME, KEY_NAME, MAX_SNAPSHOT_BYTES };
