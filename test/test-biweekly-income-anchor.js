'use strict';
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const H = require('./acceptance/harness');

const start = '2026-10-23', end = '2026-11-05';
function current(stream, opts = {}) {
  const w = H.baseWorld('2026-10-27');
  w.income.push(stream);
  return F.recommend(H.planOf(w), w.asOf, { debts: [], ...opts }).payPeriodViews.find(v => v.timelineRole === 'current');
}
const side = { id: 'side', label: 'Invented side income', frequency: 'biweekly', amount: 300, confidence: 'confirmed' };
const valid = { ...side, anchor: start };
const control = current(valid);
assert.equal(control.incomeTotal, 1700);
assert.deepEqual(F.occurrences(valid, start, end), [start]);
for (const anchor of [undefined, null, '', 'bad', '2026-02-30', 20261023, ['2026-10-23']]) {
  const stream = { ...side, anchor };
  assert.deepEqual(F.occurrences(stream, start, end), []);
  const w = H.baseWorld('2026-10-27');
  w.income.push(stream);
  const state = F.scheduledAmountState(H.planOf(w), start, end, {});
  assert.ok(state.unknowns.some(row => row.carrier === 'income' && row.id === 'side' && row.reason === 'income-anchor-invalid'));
  const v = current(stream);
  assert.equal(v.incomeTotal, null);
  assert.equal(v.incomeTrust, 'unavailable');
  assert.match(v.incomeUnavailableReason, /date/);
  assert.deepEqual(v.income, control.income.filter(row => row.id !== 'side'));
}
assert.equal(current(side, { disabled: ['side'] }).incomeTotal, 1400);
assert.equal(current({ ...side, lastDue: '2026-10-22' }).incomeTotal, 1400);
assert.equal(current({ ...side, firstDue: '2026-11-06' }).incomeTotal, 1400);
assert.equal(current({ ...side, timingBefore: { ...valid, from: '2026-11-06' } }).incomeTotal, 1700);
assert.equal(current({ ...valid, timingBefore: { ...side, from: '2026-11-06' } }).incomeTotal, null);

// A missing governing payday cannot define periods, but other dated events still expand.
const primary = H.baseWorld('2026-10-27');
delete primary.income[0].anchor;
primary.income.push(valid);
const plan = H.planOf(primary);
assert.deepEqual(F.expandEvents(plan, start, end, {}).filter(e => e.kind === 'income').map(e => [e.id, e.date]), [['side', start]]);

// The shared cadence also serves bill terms. An unreadable prior anchor has a bounded window of uncertainty.
const bw = H.baseWorld('2026-10-27');
bw.bills = [{ id: 'studio', label: 'Invented studio', frequency: 'monthly', day: 28, amount: 300,
  timingBefore: { frequency: 'biweekly', from: '2026-11-06' } }];
const billed = H.planOf(bw);
assert.equal(F.scheduledAmountState(billed, start, end, {}).status, 'unavailable');
assert.equal(F.scheduledAmountState(billed, '2026-11-06', '2026-11-19', {}).status, 'ready');
