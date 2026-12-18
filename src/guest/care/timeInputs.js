function parseLocalDateTime(value, timeZone, offset, required = false) {
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw new Error('Choose a supported time zone.'); }
  if (!value && !required) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) || !/^[+-]\d{2}:\d{2}$/.test(offset) || !Number.isFinite(Date.parse(value + offset))) throw new Error('Check the date, time and UTC offset.');
  const date = new Date(value + offset);
  const fields = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((part) => [part.type, part.value]));
  if (`${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}` !== value) throw new Error('The date, time zone and UTC offset do not match. Check them before saving.');
  return date.toISOString();
}
function timeInputs(when, timeZone = 'Africa/Lagos') {
  if (!when) return { date: '', timeZone, offset: '+01:00' };
  const date = new Date(when);
  const fields = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((part) => [part.type, part.value]));
  const local = `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
  // Compare whole seconds on both sides; the editable fields intentionally retain minute precision.
  const difference = Math.round((Date.parse(local + ':' + fields.second + 'Z') - (date.getTime() - date.getUTCMilliseconds())) / 60000), absolute = Math.abs(difference);
  return { date: local, timeZone, offset: `${difference < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}` };
}
const EMPTY_TIME_INPUT = Object.freeze({ day: '', month: '', year: '', hour: '', minute: '' });
const TIME_ZONES = Object.freeze([
  ['Africa/Lagos', 'Lagos, Nigeria'], ['Africa/Accra', 'Accra, Ghana'], ['Africa/Nairobi', 'Nairobi, Kenya'],
  ['Europe/London', 'London, United Kingdom'], ['Europe/Paris', 'Paris, France'],
  ['America/New_York', 'New York, United States'], ['America/Los_Angeles', 'Los Angeles, United States'],
  ['Asia/Kolkata', 'Kolkata, India'], ['Asia/Kathmandu', 'Kathmandu, Nepal'], ['Australia/Sydney', 'Sydney, Australia'],
]);
function friendlyTimeInputs(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...EMPTY_TIME_INPUT, ...value };
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  return match ? { year: match[1], month: match[2], day: match[3], hour: match[4], minute: match[5] } : { ...EMPTY_TIME_INPUT };
}
function localTimeValue(input) {
  if (typeof input === 'string' && input && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) throw new Error('Enter the day, month, four-digit year, hour and minute.');
  const values = friendlyTimeInputs(input), keys = Object.keys(EMPTY_TIME_INPUT);
  if (keys.every((key) => values[key] === '')) return '';
  if (keys.some((key) => typeof values[key] !== 'string') || !/^\d{4}$/.test(values.year) || Number(values.year) < 1000 || ['month', 'day', 'hour', 'minute'].some((key) => !/^\d{1,2}$/.test(values[key]))) throw new Error('Enter the day, month, four-digit year, hour and minute.');
  const year = Number(values.year), month = Number(values.month), day = Number(values.day), hour = Number(values.hour), minute = Number(values.minute);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) throw new Error('Choose a valid calendar date.');
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error('Use an hour from 0 to 23 and a minute from 0 to 59.');
  return `${values.year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
const formattedParts = (format, value) => Object.fromEntries(format.formatToParts(value).filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)]));
const calendarTime = (value) => Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute, value.second || 0);
function resolveLocalTime(input, timeZone, required = false) {
  let format;
  try { format = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
  catch { throw new Error('Choose a supported time-zone location.'); }
  const value = localTimeValue(input);
  if (!value) {
    if (required) throw new Error('Choose the date and time for this reminder.');
    return { kind: 'empty', value: '', candidates: [] };
  }
  const naive = Date.parse(value + ':00Z'), offsets = new Set();
  // Sample both sides of a clock transition; every candidate is checked against the exact local fields.
  for (const hours of [-36, -12, 0, 12, 36]) {
    const instant = naive + hours * 3600000;
    offsets.add(calendarTime(formattedParts(format, instant)) - instant);
  }
  const candidates = [...offsets].map((offset) => naive - offset).filter((instant) => calendarTime(formattedParts(format, instant)) === naive).sort((a, b) => a - b).map((instant) => {
    const when = new Date(instant).toISOString(), offset = timeInputs(when, timeZone).offset;
    // Keep the established strict round-trip validator as the final conversion boundary.
    return { when: parseLocalDateTime(value, timeZone, offset, true), offset };
  });
  return { kind: candidates.length === 0 ? 'gap' : candidates.length === 1 ? 'unique' : 'ambiguous', value, candidates };
}
function selectedLocalTime(input, timeZone, offset, required = false) {
  const resolution = resolveLocalTime(input, timeZone, required);
  if (resolution.kind === 'empty') return null;
  if (resolution.kind === 'gap') throw new Error('The clocks skip this local time. Choose another time.');
  if (resolution.kind === 'unique') return resolution.candidates[0].when;
  const selected = resolution.candidates.find((candidate) => candidate.offset === offset);
  if (!selected) throw new Error('This time happens twice. Choose the first or second occurrence.');
  return selected.when;
}
const timeZoneLabel = (timeZone) => TIME_ZONES.find(([value]) => value === timeZone)?.[1] || timeZone.split('/').slice(-1)[0].replace(/_/g, ' ');
function timeReviewLabel(when, timeZone) {
  if (!when) return 'Date and time not arranged';
  const label = new Date(when).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  return `${label} (${timeZoneLabel(timeZone)}, UTC${timeInputs(when, timeZone).offset})`;
}
module.exports = { parseLocalDateTime, timeInputs, friendlyTimeInputs, localTimeValue, resolveLocalTime, selectedLocalTime, timeZoneLabel, timeReviewLabel, TIME_ZONES };
