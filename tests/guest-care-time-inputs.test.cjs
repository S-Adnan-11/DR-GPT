const test = require('node:test'), assert = require('node:assert/strict');
const { parseLocalDateTime, timeInputs, friendlyTimeInputs, localTimeValue, resolveLocalTime, selectedLocalTime, timeReviewLabel } = require('../src/guest/care/timeInputs');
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
test('recorded UTC offsets retain equal precision for instants with seconds and milliseconds', () => {
  for (const [when, timeZone, offset, date] of [
    ['2026-12-18T12:34:56.789Z', 'UTC', '+00:00', '2026-12-18T12:34'],
    ['2026-12-18T12:34:56.789Z', 'Africa/Lagos', '+01:00', '2026-12-18T13:34'],
    ['2026-12-18T12:34:56.789Z', 'Asia/Kathmandu', '+05:45', '2026-12-18T18:19'],
    ['2026-11-01T05:30:56.789Z', 'America/New_York', '-04:00', '2026-11-01T01:30'],
    ['2026-11-01T06:30:56.789Z', 'America/New_York', '-05:00', '2026-11-01T01:30'],
    ['2026-12-18T12:34:59.999Z', 'UTC', '+00:00', '2026-12-18T12:34'],
  ]) assert.deepEqual(timeInputs(when, timeZone), { date, timeZone, offset });
});
test('friendly calendar fields resolve exact local times without asking for a technical offset', () => {
  const fields = { day: '15', month: '1', year: '2027', hour: '10', minute: '30' };
  assert.equal(localTimeValue(fields), '2027-01-15T10:30');
  for (const [zone, instant, offset] of [['Africa/Lagos', '2027-01-15T09:30:00.000Z', '+01:00'], ['Asia/Kathmandu', '2027-01-15T04:45:00.000Z', '+05:45'], ['Asia/Kolkata', '2027-01-15T05:00:00.000Z', '+05:30']]) {
    assert.deepEqual(resolveLocalTime(fields, zone), { kind: 'unique', value: '2027-01-15T10:30', candidates: [{ when: instant, offset }] });
    assert.equal(selectedLocalTime(fields, zone, '', true), instant);
    assert.match(timeReviewLabel(instant, zone), new RegExp('UTC\\' + offset));
  }
  assert.deepEqual(friendlyTimeInputs('2027-01-15T10:30'), { day: '15', month: '01', year: '2027', hour: '10', minute: '30' });
});
test('clock overlaps require an explicit occurrence and clock gaps cannot become a reminder', () => {
  const fields = friendlyTimeInputs('2026-11-01T01:30'), zone = 'America/New_York';
  assert.deepEqual(resolveLocalTime(fields, zone).candidates, [{ when: '2026-11-01T05:30:00.000Z', offset: '-04:00' }, { when: '2026-11-01T06:30:00.000Z', offset: '-05:00' }]);
  assert.throws(() => selectedLocalTime(fields, zone, '', true), /happens twice/);
  assert.throws(() => selectedLocalTime(fields, zone, '+01:00', true), /happens twice/);
  assert.equal(selectedLocalTime(fields, zone, '-04:00', true), '2026-11-01T05:30:00.000Z');
  assert.equal(selectedLocalTime(fields, zone, '-05:00', true), '2026-11-01T06:30:00.000Z');
  assert.equal(resolveLocalTime('2026-03-08T02:30', zone).kind, 'gap');
  assert.throws(() => selectedLocalTime('2026-03-08T02:30', zone, '', true), /clocks skip/);
  // Half-hour clock changes also need a deliberate choice.
  assert.equal(resolveLocalTime('2027-04-04T01:45', 'Australia/Lord_Howe').candidates.length, 2);
});
test('partial fields and impossible calendar times fail while a deliberately undecided visit stays empty', () => {
  const valid = friendlyTimeInputs('2028-02-29T00:00');
  assert.equal(selectedLocalTime(valid, 'Africa/Lagos', '', true), '2028-02-28T23:00:00.000Z');
  for (const fields of [{ ...valid, year: '2027' }, { ...valid, day: '31', month: '4' }, { ...valid, hour: '24' }, { ...valid, minute: '60' }, { ...valid, year: '27' }, { ...valid, day: '' }, 'invalid prior draft']) assert.throws(() => selectedLocalTime(fields, 'Africa/Lagos', ''));
  assert.equal(selectedLocalTime('', 'Africa/Lagos', ''), null);
  assert.equal(selectedLocalTime(friendlyTimeInputs(''), 'Africa/Lagos', ''), null);
  assert.throws(() => selectedLocalTime('', 'Africa/Lagos', '', true), /Choose the date/);
  assert.throws(() => selectedLocalTime(valid, 'Unknown/Zone', '', true), /supported time-zone/);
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
