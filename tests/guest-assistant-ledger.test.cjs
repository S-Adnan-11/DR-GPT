const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { Database } = require('node:sqlite');
const { pathToFileURL } = require('node:url');
const { initializeAdmissionLedger, openAdmissionStore, ADMISSION_LEDGER_FILENAME } = require('../src/assistant/admissionSqlite.cjs');
const { createAdmission } = require('../src/assistant/admission.cjs');
const ledgerId = 'fictional-ledger', ownerId = 'fictional-coordinator', start = Date.parse('2026-12-18T12:00:00Z');
const evidence = { zeroCost: true, accountOwned: true, windowId: 'fictional-window', model: 'fictional-model', verifiedAt: start, freeRemainingUnits: 1000000 };
const initial = () => ({ schemaVersion: 1, windowId: evidence.windowId, ownerId, halted: false, reservations: [] });
const reserve = (id) => ({ requestId: `request-${id}`, fixtureId: 'fictional-visit', manifestDigest: 'a'.repeat(64), maximumUnits: 100 });
const hash = (filename) => createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
function fixture(t, state = initial()) {
  const temporary = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'drgpt-admission-test-'))), directory = path.join(temporary, 'ledger');
  const stores = [], children = [];
  t.after(async () => {
    for (const item of children) { if (item.child.exitCode === null) item.child.kill(); await item.done; }
    for (const store of stores) await store.close();
    const resolved = fs.realpathSync.native(temporary);
    assert.equal(resolved, temporary);
    assert.match(path.basename(resolved), /^drgpt-admission-test-/);
    assert.equal(path.dirname(resolved), fs.realpathSync.native(os.tmpdir()));
    fs.rmSync(resolved, { recursive: true });
  });
  initializeAdmissionLedger({ directory, ledgerId, initialState: state });
  return { temporary, directory, filename: path.join(directory, ADMISSION_LEDGER_FILENAME), options: { directory, ledgerId },
    open() { const store = openAdmissionStore({ directory, ledgerId }); stores.push(store); return store; },
    track(item) { children.push(item); return item; } };
}
function worker(options, action) {
  const source = `
    const options=JSON.parse(process.argv[1]),action=process.argv[2];
    const {openAdmissionStore}=require(options.storageModule);
    const {createAdmission}=require(options.admissionModule);
    (async()=>{
      if(action==='lock'){
        const {Database}=require('node:sqlite'),{pathToFileURL}=require('node:url');
        const db=new Database(pathToFileURL(options.filename).href+'?mode=rw');db.exec('BEGIN IMMEDIATE');
        process.send('ready');process.once('message',()=>{db.exec('ROLLBACK');db.close();process.exit(0);});return;
      }
      const store=openAdmissionStore(options);
      const admission=createAdmission({store,evidence:options.evidence,now:()=>options.start,ownerId:options.ownerId});
      process.send('ready');process.once('message',async()=>{
        try{await admission.reserve(options.reservation);process.stdout.write(JSON.stringify({ok:true}),()=>{
          if(action==='crash')process.exit(17);else store.close().then(()=>process.exit(0));
        });}catch(error){process.stdout.write(JSON.stringify({ok:false,code:error.code}),()=>store.close().then(()=>process.exit(0)));}
      });
    })().catch(()=>process.exit(31));
  `;
  const child = spawn(process.execPath, ['-e', source, JSON.stringify({ ...options, evidence, start, ownerId,
    storageModule: require.resolve('../src/assistant/admissionSqlite.cjs'), admissionModule: require.resolve('../src/assistant/admission.cjs') }), action], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '', errors = '';
  const deadline = setTimeout(() => child.kill(), 10000); deadline.unref();
  child.stdout.on('data', (data) => { output += data; }); child.stderr.on('data', (data) => { errors += data; });
  const ready = new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); child.once('exit', (code) => reject(new Error('Worker failed before ready: ' + code))); });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => { clearTimeout(deadline); try { resolve({ code, result: output ? JSON.parse(output) : null, errors }); } catch (error) { reject(error); } });
  });
  return { child, ready, done };
}

test('provisioning is explicit and refuses missing state, an existing directory or a second lifetime', async (t) => {
  const f = fixture(t), before = hash(f.filename);
  assert.throws(() => initializeAdmissionLedger({ directory: path.join(f.temporary, 'missing-state'), ledgerId }));
  assert.equal(fs.existsSync(path.join(f.temporary, 'missing-state')), false);
  assert.throws(() => initializeAdmissionLedger({ ...f.options, initialState: initial() }));
  assert.equal(hash(f.filename), before);
  const store = f.open();
  assert.deepEqual(await store.inspect(), initial());
  assert.throws(() => openAdmissionStore({ ...f.options, ledgerId: 'different-ledger' }));
  assert.equal(hash(f.filename), before);
});

test('actual multiprocess reservations share one atomic concurrency limit', async (t) => {
  const f = fixture(t), workers = Array.from({ length: 8 }, (_, index) => f.track(worker({ ...f.options, reservation: reserve(index) }, 'reserve')));
  await Promise.all(workers.map((item) => item.ready)); workers.forEach(({ child }) => child.send('go'));
  const results = await Promise.all(workers.map((item) => item.done));
  assert.ok(results.every((item) => item.code === 0));
  assert.equal(results.filter((item) => item.result.ok).length, 2);
  assert.ok(results.filter((item) => !item.result.ok).every((item) => item.result.code === 'concurrency-limit'));
  const store = f.open();
  const state = await store.inspect(); assert.equal(state.reservations.length, 2);
  assert.equal(state.reservations.reduce((sum, item) => sum + item.unitsCharged, 0), 200);
});

test('a process crash after committed reservation keeps its full charge and blocks a new coordinator', async (t) => {
  const f = fixture(t), crashed = f.track(worker({ ...f.options, reservation: reserve('crash') }, 'crash'));
  await crashed.ready; crashed.child.send('go'); const result = await crashed.done;
  assert.equal(result.code, 17); assert.equal(result.result.ok, true);
  const store = f.open();
  const record = (await store.inspect()).reservations[0];
  assert.equal(record.status, 'reserved'); assert.equal(record.active, true); assert.equal(record.unitsCharged, 100);
  const restarted = createAdmission({ store, evidence, now: () => start, ownerId: 'different-coordinator' });
  await assert.rejects(restarted.reserve(reserve('after-crash')), { code: 'ledger-recovery-required' });
  assert.deepEqual((await store.inspect()).reservations, [record]);
});

test('rollback preserves the ledger on thrown, async or invalid transaction results', async (t) => {
  const f = fixture(t), store = f.open();
  const before = await store.inspect(), beforeHash = hash(f.filename);
  await assert.rejects(store.transact((state) => { state.halted = true; throw Error('fictional private callback detail'); }), { message: 'admission-unavailable' });
  await assert.rejects(store.transact(async (state) => { state.halted = true; return { state, value: true }; }), { code: 'admission-unavailable' });
  await assert.rejects(store.transact((state) => ({ state: { ...state, question: 'forbidden body' }, value: true })), { code: 'ledger-recovery-required' });
  await assert.rejects(store.transact((state) => { state.halted = true; return { state, value: undefined }; }), { code: 'admission-unavailable' });
  assert.deepEqual(await store.inspect(), before);
  assert.equal(hash(f.filename), beforeHash);
  await store.close();
  const reopened = f.open();
  assert.deepEqual(await reopened.inspect(), before);
});

test('reservation history, immutable metadata and a critical halt cannot be reset', async (t) => {
  const f = fixture(t), store = f.open();
  const admission = createAdmission({ store, evidence, now: () => start, ownerId });
  await admission.reserve(reserve('kept')); await admission.settle('request-kept', { status: 'rejected', finished: true, unitsUsed: 40, critical: true });
  const before = await store.inspect();
  for (const edit of [(state) => { state.reservations = []; }, (state) => { state.windowId = 'new-window'; },
    (state) => { state.reservations[0].unitBudget = 200; }, (state) => { state.halted = false; },
    (state) => { state.reservations[0].fixtureId = 'different-fixture'; }]) {
    await assert.rejects(store.transact((state) => { edit(state); return { state, value: null }; }), { code: 'ledger-recovery-required' });
    assert.deepEqual(await store.inspect(), before);
  }
  await assert.rejects(admission.reserve(reserve('blocked')), { code: 'qualification-halted' });
});

test('missing, empty, corrupt and unsupported ledgers are preserved rather than recreated', async (t) => {
  for (const mode of ['missing', 'empty', 'corrupt', 'schema']) {
    const f = fixture(t);
    if (mode === 'missing') fs.unlinkSync(f.filename);
    if (mode === 'empty') fs.writeFileSync(f.filename, '');
    if (mode === 'corrupt') fs.writeFileSync(f.filename, Buffer.alloc(8192, 0x7f));
    if (mode === 'schema') { const db = new Database(f.filename); db.exec('PRAGMA user_version=9'); db.close(); }
    const before = fs.existsSync(f.filename) ? hash(f.filename) : null;
    assert.throws(() => openAdmissionStore(f.options), { code: 'ledger-recovery-required' });
    assert.equal(fs.existsSync(f.filename), before !== null);
    if (before) assert.equal(hash(f.filename), before);
    assert.throws(() => initializeAdmissionLedger({ ...f.options, initialState: initial() }));
  }
});

test('a reconciled lifetime ledger still enforces the final attempt after close and reopen', async (t) => {
  const state = initial();
  state.reservations = Array.from({ length: 199 }, (_, index) => ({ requestId: 'earlier-' + index, fixtureId: 'fictional-visit', manifestDigest: 'a'.repeat(64), model: evidence.model,
    requestedAt: start - 7 * 86400000 + Math.floor(index / 40) * 86400000 + (index % 40) * 60000,
    unitBudget: 100, unitsCharged: 70, status: 'complete', active: false }));
  const f = fixture(t, state), store = f.open(), admission = createAdmission({ store, evidence, now: () => start, ownerId });
  await admission.reserve(reserve('last'));
  await admission.settle('request-last', { status: 'complete', finished: true, unitsUsed: 50 });
  await store.close();
  const reopened = f.open(), next = createAdmission({ store: reopened, evidence, now: () => start, ownerId: 'next-coordinator' });
  await assert.rejects(next.reserve(reserve('over-limit')), { code: 'lifetime-limit' });
  assert.equal((await reopened.inspect()).reservations.length, 200);
  await assert.rejects(createAdmission({ store: reopened, evidence: { ...evidence, windowId: 'reset-window' }, now: () => start }).reserve(reserve('reset')), { code: 'ledger-recovery-required' });
});

test('unexpected body fields, excess reservations and ambiguous JSON never enter durable storage', async (t) => {
  const f = fixture(t), store = f.open();
  await assert.rejects(store.transact((state) => { state.answer = 'unwanted body'; return { state, value: null }; }));
  const admission = createAdmission({ store, evidence, now: () => start, ownerId });
  await admission.reserve(reserve('valid'));
  const record = (await store.inspect()).reservations[0];
  await assert.rejects(store.transact((state) => { state.reservations = Array.from({ length: 201 }, (_, index) => ({ ...record, requestId: 'request-' + index })); return { state, value: null }; }));
  await store.close();
  const db = new Database(f.filename); const payload = JSON.stringify(initial()).replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1');
  db.prepare('UPDATE admission_ledger SET payload=?').run(payload); db.close();
  const before = hash(f.filename); assert.throws(() => openAdmissionStore(f.options)); assert.equal(hash(f.filename), before);
});

test('wrong paths, directory links and hard-linked files fail closed', async (t) => {
  const f = fixture(t);
  assert.throws(() => openAdmissionStore({ directory: '.', ledgerId }));
  assert.throws(() => openAdmissionStore({ directory: pathToFileURL(f.directory).href, ledgerId }));
  const linked = path.join(f.temporary, 'linked'); fs.symlinkSync(f.directory, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => openAdmissionStore({ directory: linked, ledgerId }));
  const hardlink = path.join(f.temporary, 'duplicate.sqlite'); fs.linkSync(f.filename, hardlink);
  assert.throws(() => openAdmissionStore(f.options));
});

test('a locked writer returns a bounded unavailable result without executing another callback', async (t) => {
  const f = fixture(t), store = f.open();
  const locked = f.track(worker({ filename: f.filename }, 'lock'));
  await locked.ready; let invoked = false;
  await assert.rejects(store.transact((state) => { invoked = true; return { state, value: null }; }), { code: 'admission-unavailable' });
  assert.equal(invoked, false); locked.child.send('release'); assert.equal((await locked.done).code, 0);
  assert.deepEqual(await store.inspect(), initial());
});

test('close waits accepted work, rejects new work and remains idempotent', async (t) => {
  const f = fixture(t), store = f.open();
  const admission = createAdmission({ store, evidence, now: () => start, ownerId });
  const accepted = admission.reserve(reserve('before-close')), closed = store.close();
  assert.equal(store.close(), closed);
  await assert.rejects(admission.reserve(reserve('after-close')), { code: 'admission-unavailable' });
  await accepted; await closed; await assert.rejects(store.inspect(), { code: 'admission-unavailable' });
  const reopened = f.open();
  assert.equal((await reopened.inspect()).reservations[0].requestId, 'request-before-close');
});
