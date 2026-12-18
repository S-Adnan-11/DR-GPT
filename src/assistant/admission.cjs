const clone = (value) => JSON.parse(JSON.stringify(value));
const { randomUUID } = require('node:crypto');
const fail = (code) => Object.assign(new Error(code), { code });
const LIMITS = Object.freeze({ lifetime: 200, daily: 50, minute: 5, concurrent: 2 });
const identifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);

// Test/local storage only. A server adapter must commit this transaction durably and atomically.
function createMemoryAdmissionStore(initial = null) {
  let state = initial ? clone(initial) : null, queue = Promise.resolve();
  return {
    transact(operation) {
      const work = queue.then(async () => { const draft = clone(state); const result = await operation(draft); state = clone(result.state); return clone(result.value); });
      queue = work.catch(() => {}); return work;
    },
    inspect: () => clone(state),
  };
}
function createAdmission({ store, evidence, now = Date.now, ownerId = randomUUID() }) {
  if (!store || typeof store.transact !== 'function') throw fail('missing-atomic-storage');
  if (!identifier(ownerId)) throw fail('invalid-coordinator');
  evidence = evidence ? Object.freeze(clone(evidence)) : null;
  const validEvidence = () => evidence?.zeroCost === true && evidence?.accountOwned === true && identifier(evidence.windowId) && identifier(evidence.model) &&
    Number.isSafeInteger(evidence.freeRemainingUnits) && evidence.freeRemainingUnits > 0 && Number.isFinite(evidence.verifiedAt) && now() >= evidence.verifiedAt && now() - evidence.verifiedAt <= 24 * 60 * 60 * 1000;
  function stateFor(state) {
    if (!validEvidence()) throw fail('unverified-free-allowance');
    if (state === null) return { schemaVersion: 1, windowId: evidence.windowId, ownerId, halted: false, reservations: [] };
    if (Object.keys(state).some((key) => !['schemaVersion', 'windowId', 'ownerId', 'halted', 'reservations'].includes(key)) || state.schemaVersion !== 1 || state.windowId !== evidence.windowId || !identifier(state.ownerId) || typeof state.halted !== 'boolean' || !Array.isArray(state.reservations) || state.reservations.length > LIMITS.lifetime) throw fail('ledger-recovery-required');
    const ids = new Set();
    for (const record of state.reservations) {
      if (!record || Object.keys(record).some((key) => !['requestId', 'fixtureId', 'manifestDigest', 'model', 'requestedAt', 'unitBudget', 'unitsCharged', 'status', 'active'].includes(key)) ||
        !identifier(record.requestId) || !identifier(record.fixtureId) || ids.has(record.requestId) || record.model !== evidence.model || !/^[a-f0-9]{64}$/.test(record.manifestDigest) ||
        !Number.isSafeInteger(record.requestedAt) || !Number.isSafeInteger(record.unitBudget) || record.unitBudget <= 0 || !Number.isSafeInteger(record.unitsCharged) || record.unitsCharged < 0 || record.unitsCharged > record.unitBudget ||
        !['reserved', 'uncertain', 'complete', 'rejected', 'not-dispatched'].includes(record.status) || typeof record.active !== 'boolean') throw fail('ledger-recovery-required');
      ids.add(record.requestId);
    }
    if (state.ownerId !== ownerId && state.reservations.some((record) => record.active)) throw fail('ledger-recovery-required');
    state.ownerId = ownerId;
    return state;
  }
  return {
    async reserve({ requestId, fixtureId, manifestDigest, maximumUnits }) {
      return store.transact((saved) => {
        const state = stateFor(saved), time = now();
        if (!identifier(requestId) || !identifier(fixtureId) || !/^[a-f0-9]{64}$/.test(manifestDigest) || !Number.isSafeInteger(maximumUnits) || maximumUnits <= 0) throw fail('invalid-reservation');
        if (state.halted) throw fail('qualification-halted');
        if (state.reservations.some((record) => record.requestId === requestId)) throw fail('duplicate-request');
        const day = new Date(time).toISOString().slice(0, 10), records = state.reservations;
        if (records.length >= LIMITS.lifetime) throw fail('lifetime-limit');
        if (records.filter((record) => new Date(record.requestedAt).toISOString().slice(0, 10) === day).length >= LIMITS.daily) throw fail('daily-limit');
        if (records.filter((record) => time - record.requestedAt < 60000).length >= LIMITS.minute) throw fail('minute-limit');
        if (records.filter((record) => record.active).length >= LIMITS.concurrent) throw fail('concurrency-limit');
        if (records.reduce((sum, record) => sum + record.unitsCharged, 0) + maximumUnits > Math.floor(evidence.freeRemainingUnits * 0.8)) throw fail('free-reserve-limit');
        const reservation = { requestId, fixtureId, manifestDigest, model: evidence.model, requestedAt: time, unitBudget: maximumUnits, unitsCharged: maximumUnits, status: 'reserved', active: true };
        records.push(reservation); return { state, value: reservation };
      });
    },
    async settle(requestId, { status, unitsUsed, finished = false, critical = false } = {}) {
      return store.transact((saved) => {
        const state = stateFor(saved), record = state.reservations.find((item) => item.requestId === requestId);
        if (!record || !['uncertain', 'complete', 'rejected', 'not-dispatched'].includes(status)) throw fail('invalid-settlement');
        if (status === 'uncertain' && finished) throw fail('unconfirmed-dispatch');
        if (unitsUsed !== undefined && (!Number.isSafeInteger(unitsUsed) || unitsUsed < 0 || unitsUsed > record.unitBudget)) throw fail('invalid-usage');
        // An unknown dispatch remains fully charged and occupies concurrency until reconciled.
        record.status = status; record.active = !finished;
        if (finished && unitsUsed !== undefined) record.unitsCharged = unitsUsed;
        if (critical) state.halted = true;
        return { state, value: record };
      });
    },
  };
}
module.exports = { createAdmission, createMemoryAdmissionStore, ADMISSION_LIMITS: LIMITS };
