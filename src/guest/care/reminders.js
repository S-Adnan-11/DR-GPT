const { deliveryWindow } = require('./deliveryPolicy');
function validDate(value) { const result = new Date(value); if (!Number.isFinite(result.getTime())) throw new Error('Choose a valid reminder date.'); return result; }
function formatter(timeZone) { return new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
function parts(format, date) { return Object.fromEntries(format.formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)])); }
const calendarMs = (date) => Date.UTC(date.year, date.month - 1, date.day, date.hour || 0, date.minute || 0, date.second || 0);

// The recorded zone remains fixed during travel. Ambiguous/gap times require review.
function nextDailyOccurrence(schedule, after) {
  if (!schedule || schedule.kind !== 'daily-wall-clock' || !Number.isInteger(schedule.hour) || schedule.hour < 0 || schedule.hour > 23 || !Number.isInteger(schedule.minute) || schedule.minute < 0 || schedule.minute > 59 || typeof schedule.timeZone !== 'string') throw new Error('Confirm the reminder time and time zone.');
  const format = formatter(schedule.timeZone), from = validDate(after), local = parts(format, from);
  for (let day = 0; day < 3; day += 1) {
    const calendar = new Date(Date.UTC(local.year, local.month - 1, local.day + day));
    const target = { year: calendar.getUTCFullYear(), month: calendar.getUTCMonth() + 1, day: calendar.getUTCDate(), hour: schedule.hour, minute: schedule.minute, second: 0 };
    const naive = calendarMs(target), offsets = new Set();
    for (const shift of [-36, -12, 0, 12, 36]) {
      const sample = naive + shift * 3600000;
      offsets.add(calendarMs(parts(format, sample)) - sample);
    }
    const candidates = [...offsets].map((offset) => naive - offset).filter((candidate) => calendarMs(parts(format, candidate)) === naive).sort((a, b) => a - b);
    if (candidates.length && candidates.every((candidate) => candidate <= from.getTime())) continue;
    if (!candidates.length && day === 0 && naive <= calendarMs(local)) continue;
    if (candidates.length !== 1) return { status: 'needs-review', reason: candidates.length ? 'ambiguous-local-time' : 'nonexistent-local-time', timeZone: schedule.timeZone, localDate: `${target.year}-${String(target.month).padStart(2, '0')}-${String(target.day).padStart(2, '0')}` };
    if (candidates[0] > from.getTime()) return { status: 'ready', when: new Date(candidates[0]).toISOString(), timeZone: schedule.timeZone };
  }
  throw new Error('The next reminder could not be calculated.');
}

function createReminderCoordinator({ storage, platform, now = () => new Date().toISOString() }) {
  let queue = Promise.resolve();
  function run(work) { const result = queue.then(work); queue = result.catch(() => {}); return result; }
  const genericContent = Object.freeze({ title: 'Your saved reminder', body: 'Open DR. GPT to view your plan.' });
  const current = async (reminder) => {
    const latest = await storage.get(reminder.id);
    return latest && (latest.revision || 0) === (reminder.revision || 0) ? latest : null;
  };
  const update = (reminder, patch) => storage.update(reminder.id, patch, { expectedRevision: reminder.revision || 0 });
  return {
    reconcile() {
      return run(async () => {
        const records = await storage.list(), pending = await platform.list();
        const permission = await platform.permission();
        const report = [];
        for (const reminder of records) {
          if (!await current(reminder)) continue;
          const identifier = `drgpt:${reminder.id}`;
          const existing = pending.find((notification) => notification.identifier === identifier);
          if (['cancelled', 'cancel-pending'].includes(reminder.status)) {
            try {
              if (existing || reminder.platformId) await platform.cancel(identifier);
              if (await update(reminder, { status: 'cancelled', platformId: null })) report.push({ id: reminder.id, status: 'cancelled' });
            } catch { if (await update(reminder, { status: 'cancel-pending' })) report.push({ id: reminder.id, status: 'cancel-pending' }); }
            continue;
          }
          let expiry = reminder.when;
          if (reminder.deliveryPolicy) {
            try { expiry = deliveryWindow(reminder.when, reminder.deliveryPolicy).expiresAt; }
            catch { if (await update(reminder, { status: 'unavailable' })) report.push({ id: reminder.id, status: 'unavailable' }); continue; }
          }
          if (reminder.status === 'expired' || !Number.isFinite(Date.parse(expiry)) || Date.parse(expiry) <= Date.parse(now())) {
            try { if (existing || reminder.platformId) await platform.cancel(identifier); }
            catch { if (await update(reminder, { status: 'cancel-pending', platformId: identifier })) report.push({ id: reminder.id, status: 'cancel-pending' }); continue; }
            if (await update(reminder, { status: 'expired', platformId: null })) report.push({ id: reminder.id, status: 'expired' }); continue;
          }
          if (reminder.deliveryPolicy) {
            // A legacy request has no occurrence version or expiry window. Remove
            // it before refusing this interface; retain uncertain cleanup identity.
            let retained = existing ? identifier : reminder.platformId || null;
            if (retained) { try { await platform.cancel(identifier); retained = null; } catch {} }
            if (await update(reminder, { status: 'unavailable', platformId: retained })) report.push({ id: reminder.id, status: 'unavailable' });
            continue;
          }
          if (permission !== 'granted' || platform.available !== true) {
            if (existing) {
              try { await platform.cancel(identifier); }
              catch { if (await update(reminder, { status: 'cancel-pending', platformId: identifier })) report.push({ id: reminder.id, status: 'cancel-pending' }); continue; }
            }
            if (await update(reminder, { status: 'unavailable', platformId: existing ? null : reminder.platformId || null })) report.push({ id: reminder.id, status: 'unavailable' }); continue;
          }
          let acknowledgement = reminder;
          try {
            if (!existing || existing.when !== reminder.when) {
              if (existing) await platform.cancel(identifier);
              // Persist the possible OS identity before dispatch. If cancellation
              // wins while scheduling is pending, even a failed cleanup or missing
              // OS listing must retain enough information to retry cancellation.
              if (!await update(reminder, { status: 'saved', platformId: identifier })) { report.push({ id: reminder.id, status: 'changed' }); continue; }
              acknowledgement = { ...reminder, status: 'saved', platformId: identifier, revision: (reminder.revision || 0) + 1 };
              if (!await current(acknowledgement)) { report.push({ id: reminder.id, status: 'changed' }); continue; }
              const returned = await platform.schedule({ identifier, when: reminder.when, content: genericContent, exact: false });
              if (returned !== identifier) throw new Error('Unconfirmed notification identity.');
            }
            // Stable identifiers let the next pass recover if acknowledgement storage fails.
            if (await update(acknowledgement, { status: 'scheduled', platformId: identifier })) report.push({ id: reminder.id, status: 'scheduled' });
            else {
              // Cancellation/edit won the race. Remove the old OS request without changing the new record.
              try { await platform.cancel(identifier); } catch { /* The next namespace reconciliation retries cleanup. */ }
              report.push({ id: reminder.id, status: 'changed' });
            }
          } catch {
            if (await update(acknowledgement, { status: 'unavailable', platformId: identifier })) report.push({ id: reminder.id, status: 'unavailable' });
            else { try { await platform.cancel(identifier); } catch {} report.push({ id: reminder.id, status: 'changed' }); }
          }
        }
        // Only this app's reminder namespace is reconciled; unrelated OS entries are untouched.
        const latestRecords = await storage.list();
        for (const notification of pending) if (notification.identifier.startsWith('drgpt:') && !latestRecords.some((record) => `drgpt:${record.id}` === notification.identifier)) await platform.cancel(notification.identifier);
        return report;
      });
    },
  };
}
module.exports = { nextDailyOccurrence, createReminderCoordinator };
