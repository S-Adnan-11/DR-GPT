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
  const fields = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((part) => [part.type, part.value]));
  const local = `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
  const difference = Math.round((Date.parse(local + 'Z') - date.getTime()) / 60000), absolute = Math.abs(difference);
  return { date: local, timeZone, offset: `${difference < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}` };
}
module.exports = { parseLocalDateTime, timeInputs };
