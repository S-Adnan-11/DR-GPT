const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Database } = require('node:sqlite');

const FILENAME = 'admission-v1.sqlite';
const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const APPLICATION_ID = 0x44524731;
const CREATE_TABLE = 'CREATE TABLE admission_ledger (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), format INTEGER NOT NULL CHECK(format = 1), ledger_id TEXT NOT NULL, payload TEXT NOT NULL) STRICT';
const identifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const clone = (value) => JSON.parse(JSON.stringify(value));
const fail = (code = 'ledger-recovery-required') => Object.assign(new Error(code), { code });
const operationCodes = new Set(['unverified-free-allowance', 'ledger-recovery-required', 'invalid-reservation', 'qualification-halted', 'duplicate-request', 'lifetime-limit', 'daily-limit', 'minute-limit', 'concurrency-limit', 'free-reserve-limit', 'invalid-settlement', 'unconfirmed-dispatch', 'invalid-usage']);
const safeError = (error) => fail(operationCodes.has(error?.code) ? error.code : 'admission-unavailable');
const openError = (error) => fail(['EACCES', 'EPERM'].includes(error?.code) || [5, 6].includes(error?.errcode & 255) ? 'admission-unavailable' : 'ledger-recovery-required');
function exact(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Object.keys(descriptors).length === fields.length && fields.every((key) => descriptors[key]?.enumerable && Object.prototype.hasOwnProperty.call(descriptors[key], 'value'));
}
function encodeState(state) {
  if (!exact(state, ['schemaVersion', 'windowId', 'ownerId', 'halted', 'reservations']) || state.schemaVersion !== 1 || !identifier(state.windowId) || !identifier(state.ownerId) || typeof state.halted !== 'boolean' || !Array.isArray(state.reservations) || state.reservations.length > 200) throw fail();
  const ids = new Set(); let total = 0;
  for (const record of state.reservations) {
    if (!exact(record, ['requestId', 'fixtureId', 'manifestDigest', 'model', 'requestedAt', 'unitBudget', 'unitsCharged', 'status', 'active']) ||
      !identifier(record.requestId) || !identifier(record.fixtureId) || !identifier(record.model) || !/^[a-f0-9]{64}$/.test(record.manifestDigest) || ids.has(record.requestId) ||
      !Number.isSafeInteger(record.requestedAt) || record.requestedAt < 0 || !Number.isFinite(new Date(record.requestedAt).getTime()) ||
      !Number.isSafeInteger(record.unitBudget) || record.unitBudget < 1 || !Number.isSafeInteger(record.unitsCharged) || record.unitsCharged < 0 || record.unitsCharged > record.unitBudget ||
      !['reserved', 'uncertain', 'complete', 'rejected', 'not-dispatched'].includes(record.status) || typeof record.active !== 'boolean' ||
      (record.active && record.unitsCharged !== record.unitBudget) || (['reserved', 'uncertain'].includes(record.status) && !record.active)) throw fail();
    ids.add(record.requestId); total += record.unitsCharged;
    if (!Number.isSafeInteger(total)) throw fail();
  }
  const json = JSON.stringify(state);
  if (Buffer.byteLength(json) > MAX_PAYLOAD_BYTES) throw fail();
  return json;
}
function preserveHistory(before, after) {
  if (after.windowId !== before.windowId || after.reservations.length < before.reservations.length || (before.halted && !after.halted) || (after.ownerId !== before.ownerId && before.reservations.some((record) => record.active))) throw fail();
  const immutable = ['requestId', 'fixtureId', 'manifestDigest', 'model', 'requestedAt', 'unitBudget'];
  before.reservations.forEach((record, index) => {
    if (immutable.some((key) => record[key] !== after.reservations[index][key])) throw fail();
  });
}
function directoryPath(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0') || /^(?:\\\\|\/\/|file:)/i.test(directory)) throw fail();
  return path.resolve(directory);
}
function samePath(left, right) { return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right; }
function checkDirectory(directory) {
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(fs.realpathSync.native(current), current)) throw fail();
    if (current === path.dirname(current)) break;
  }
}
function fileIdentity(filename) {
  const stat = fs.lstatSync(filename, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.ino === 0n || stat.size < 4096n || stat.size > BigInt(MAX_FILE_BYTES)) throw fail();
  return `${stat.dev}:${stat.ino}`;
}
function checkPath(directory, filename, identity) {
  checkDirectory(directory);
  if (!samePath(fs.realpathSync.native(filename), filename) || fileIdentity(filename) !== identity) throw fail();
  for (const suffix of ['-journal', '-wal', '-shm']) {
    let stat;
    try { stat = fs.lstatSync(filename + suffix, { bigint: true }); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (suffix !== '-journal' || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > BigInt(MAX_FILE_BYTES)) throw fail();
  }
}
function query(db, sql, parameters = [], all = false) {
  const statement = db.prepare(sql);
  try { return statement[all ? 'all' : 'get'](...parameters); } finally { statement.close(); }
}
function run(db, sql, parameters) {
  const statement = db.prepare(sql);
  try { return statement.run(...parameters); } finally { statement.close(); }
}
function connect(filename, readOnly) {
  return new Database(pathToFileURL(filename).href + (readOnly ? '?mode=ro' : '?mode=rw'), {
    readOnly, timeout: 250, defensive: true, allowExtension: false, enableDoubleQuotedStringLiterals: false,
    limits: { length: MAX_PAYLOAD_BYTES + 4096, sqlLength: 16384, attach: 0 },
  });
}
function readState(db, ledgerId) {
  const schema = query(db, 'SELECT type, name, sql FROM sqlite_master ORDER BY name', [], true);
  if (schema.length !== 1 || schema[0].type !== 'table' || schema[0].name !== 'admission_ledger' || schema[0].sql !== CREATE_TABLE ||
    query(db, 'PRAGMA application_id').application_id !== APPLICATION_ID || query(db, 'PRAGMA user_version').user_version !== 1 || query(db, 'PRAGMA journal_mode').journal_mode !== 'delete') throw fail();
  const rows = query(db, 'SELECT singleton, format, ledger_id, payload, length(CAST(payload AS BLOB)) AS bytes FROM admission_ledger LIMIT 2', [], true);
  if (rows.length !== 1 || rows[0].singleton !== 1 || rows[0].format !== 1 || rows[0].ledger_id !== ledgerId || rows[0].bytes > MAX_PAYLOAD_BYTES || typeof rows[0].payload !== 'string') throw fail();
  let state;
  try { state = JSON.parse(rows[0].payload); } catch { throw fail(); }
  if (encodeState(state) !== rows[0].payload) throw fail();
  return state;
}

// This is an explicit provisioning operation, never called while opening a store.
// Its supplied snapshot must reconcile all prior attempts before a directory is created.
function initializeAdmissionLedger({ directory, ledgerId, initialState } = {}) {
  const json = encodeState(initialState);
  if (!identifier(ledgerId)) throw fail();
  const resolved = directoryPath(directory), filename = path.join(resolved, FILENAME);
  let db;
  try {
    checkDirectory(path.dirname(resolved));
    fs.mkdirSync(resolved, { mode: 0o700 }); // Refuse even an empty existing directory.
    const descriptor = fs.openSync(filename, 'wx', 0o600); fs.closeSync(descriptor);
    db = connect(filename, false);
    db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=1; BEGIN IMMEDIATE; ${CREATE_TABLE};`);
    run(db, 'INSERT INTO admission_ledger (singleton, format, ledger_id, payload) VALUES (?, ?, ?, ?)', [1, 1, ledgerId, json]);
    if (encodeState(readState(db, ledgerId)) !== json) throw fail();
    db.exec('COMMIT');
    db.close(); db = null;
    const descriptorAfter = fs.openSync(filename, 'r+');
    try { fs.fsyncSync(descriptorAfter); } finally { fs.closeSync(descriptorAfter); }
    return { ledgerId };
  } catch (error) {
    if (db) { try { if (db.isTransaction) db.exec('ROLLBACK'); } catch {} try { db.close(); } catch {} }
    // Leave partial provisioning files in place for recovery; never overwrite/retry them.
    throw openError(error);
  }
}

function openAdmissionStore({ directory, ledgerId } = {}) {
  if (!identifier(ledgerId)) throw fail();
  const resolved = directoryPath(directory), filename = path.join(resolved, FILENAME);
  let db, identity;
  try {
    checkDirectory(resolved); identity = fileIdentity(filename); checkPath(resolved, filename, identity);
    const readonly = connect(filename, true);
    try {
      readonly.exec('PRAGMA trusted_schema=OFF');
      if (query(readonly, 'PRAGMA quick_check(1)').quick_check !== 'ok') throw fail();
      readState(readonly, ledgerId);
    } finally { readonly.close(); }
    checkPath(resolved, filename, identity);
    db = connect(filename, false);
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL');
    checkPath(resolved, filename, identity); readState(db, ledgerId);
  } catch (error) { if (db) try { db.close(); } catch {} throw openError(error); }
  let queue = Promise.resolve(), closing = false, closeResult;
  const enqueue = (operation) => { const result = queue.then(operation); queue = result.catch(() => {}); return result; };
  return {
    transact(operation) {
      if (closing || typeof operation !== 'function') return Promise.reject(fail('admission-unavailable'));
      return enqueue(() => {
        try {
          checkPath(resolved, filename, identity);
          db.exec('BEGIN IMMEDIATE');
          const before = readState(db, ledgerId), result = operation(clone(before));
          if (!exact(result, ['state', 'value']) || typeof result.then === 'function') {
            // Observe a rejected async result, but never await work while holding this lock.
            if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});
            throw fail('admission-unavailable');
          }
          const json = encodeState(result.state); preserveHistory(before, result.state);
          const response = clone(result.value);
          if (run(db, 'UPDATE admission_ledger SET payload = ? WHERE singleton = ?', [json, 1]).changes !== 1 || encodeState(readState(db, ledgerId)) !== json) throw fail();
          checkPath(resolved, filename, identity);
          db.exec('COMMIT');
          checkPath(resolved, filename, identity);
          return response;
        } catch (error) {
          try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { closing = true; }
          throw safeError(error);
        }
      });
    },
    inspect() {
      if (closing) return Promise.reject(fail('admission-unavailable'));
      return enqueue(() => {
        try { checkPath(resolved, filename, identity); return clone(readState(db, ledgerId)); }
        catch (error) { throw safeError(error); }
      });
    },
    close() {
      if (!closeResult) {
        closing = true;
        closeResult = enqueue(() => { try { db.close(); } catch (error) { throw safeError(error); } });
      }
      return closeResult;
    },
  };
}

module.exports = { initializeAdmissionLedger, openAdmissionStore, ADMISSION_LEDGER_FILENAME: FILENAME, MAX_ADMISSION_PAYLOAD_BYTES: MAX_PAYLOAD_BYTES };
