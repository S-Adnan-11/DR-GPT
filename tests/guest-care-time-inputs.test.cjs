const test = require('node:test'), assert = require('node:assert/strict');
const { parseLocalDateTime, timeInputs } = require('../src/guest/care/timeInputs');
const { createRouter, HOME } = require('../src/guest/router');
const catalog = require('../src/catalog/catalog.json');
test('recorded time inputs round-trip exact instants including non-hour offsets and DST overlap choices', () => {
  for (const [when, timeZone] of [['2027-01-15T09:30:00Z', 'Africa/Lagos'], ['2027-01-15T09:30:00Z', 'Asia/Kathmandu'], ['2026-11-01T05:30:00Z', 'America/New_York'], ['2026-11-01T06:30:00Z', 'America/New_York']]) {
    const fields = timeInputs(when, timeZone);
    assert.equal(parseLocalDateTime(fields.date, fields.timeZone, fields.offset, true), new Date(when).toISOString());
  }
});
test('date, zone and offset mismatches never silently normalize a visit or reminder', () => {
  for (const [date, zone, offset] of [['2027-02-31T10:30', 'Africa/Lagos', '+01:00'], ['2026-03-08T02:30', 'America/New_York', '-05:00'], ['2027-01-15T10:30', 'Africa/Lagos', '+02:00'], ['2027-01-15T10:30', 'Unknown/Zone', '+01:00'], ['', 'Africa/Lagos', '+01:00']]) assert.throws(() => parseLocalDateTime(date, zone, offset, true));
  assert.equal(parseLocalDateTime('', 'Africa/Lagos', '+01:00'), null);
});
test('medicine, reminder and visit editing routes preserve the originating care record without accepting malformed IDs', () => {
  const router = createRouter(catalog), care = router.navigate([HOME], { name: 'myCare' });
  for (const name of ['medication', 'reminder', 'editVisit', 'visitReminder', 'followUpReminder', 'medicationReminder']) {
    const route = router.navigate(care, { name, id: 'record-1' }); assert.equal(route.at(-1).name, name); assert.equal(router.activeTab(route.at(-1), route), 'myCare'); assert.deepEqual(router.back(route), care);
    assert.equal(router.navigate(care, { name, id: '../outside' }), care);
  }
  for (const name of ['medicationForm', 'reminderForm']) assert.equal(router.navigate(care, { name }).at(-1).name, name);
});
test('an unavailable platform cannot confirm cancellation of a previously scheduled OS reminder', async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const { transformSync } = require('@babel/core');
  const filename = path.resolve(__dirname, '../src/platform/reminders.js'), exports = {};
  const code = transformSync(fs.readFileSync(filename, 'utf8'), { configFile: false, babelrc: false, plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')] }).code;
  vm.runInNewContext(code, { exports }, { filename });
  const platform = exports.createReminderPlatform();
  const { createReminderCoordinator } = require('../src/guest/care/reminders');
  let record = { id: 'reminder-1', revision: 1, title: 'Fictional reminder', when: '2027-01-15T09:30:00Z', status: 'cancel-pending', platformId: 'drgpt:reminder-1' };
  const storage = { async list() { return [{ ...record }]; }, async get() { return { ...record }; }, async update(_, patch) { record = { ...record, ...patch, revision: record.revision + 1 }; return true; } };
  await createReminderCoordinator({ storage, platform, now: () => '2026-12-18T12:00:00Z' }).reconcile();
  assert.equal(record.status, 'cancel-pending');
  record.platformId = null;
  await createReminderCoordinator({ storage, platform }).reconcile();
  assert.equal(record.status, 'cancelled');
});
