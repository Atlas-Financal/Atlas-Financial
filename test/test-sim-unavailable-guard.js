'use strict';
/* A withheld cash walk returns unavailable status, mission and next move. */
const assert = require('node:assert/strict');
const F = require('../public/forecast.js');
const { canonical } = require('./fixtures/budget-surface-data');
const { plan } = canonical();
const REASON = 'Card payment sent; cash inclusion or issuer minimum satisfaction is unconfirmed. Additional cash is unknown.';
const day = (date, balance) => ({ date, balance });
const sim = o => ({ min: day('2026-08-10', 1200), buffer: 500, ending: 4200, end: '2026-11-07', daily: [day('2026-08-10', 1200)], ...o });
const withheld = s => ({ ...s, status: 'unavailable', reason: REASON, min: day(null, null), ending: null,
  daily: s.daily.map(p => ({ ...p, balance: null })) });
const advice = o => ({ weekly: 1250, effectiveFrom: '2026-08-14', gap: null, funding: null, sim: sim(), ...o });
const unavailable = { id: 'unavailable', status: 'unavailable', reason: REASON };

// 1. Forecast: the withheld walk returns each function's unavailable shape.
const low = sim({ min: day('2026-09-01', 300) });            // a real below-buffer low
assert.equal(F.planStatus(advice({ sim: low }), {}).id, 'belowBuffer', 'a numeric low still classifies');
const held = advice({ sim: withheld(low) });
assert.deepEqual(F.planStatus(held, {}), unavailable, 'planStatus: withheld walk is unavailable, not Tight');
assert.deepEqual(F.planStatus(advice(), { sim: withheld(sim()) }), unavailable, 'the shown sim (opts.sim) decides');
assert.deepEqual(F.mission(held, {}, {}), { status: 'unavailable', reason: REASON, parts: [] }, 'mission: unavailable shape');
assert.deepEqual(F.nextMove(plan, held, {}), unavailable, 'nextMove: unavailable shape');

const incomeReason = 'Income is unconfirmed.';
const unconfirmedIncome = advice({ incomeReconciliation: { status: 'unavailable', reason: incomeReason } });
const incomeUnavailable = { ...unavailable, reason: incomeReason };
assert.deepEqual(F.planStatus(unconfirmedIncome, {}), incomeUnavailable, 'planStatus keeps the income reason');
assert.deepEqual(F.mission(unconfirmedIncome, {}, {}),
  { status: 'unavailable', reason: incomeReason, parts: [] }, 'mission keeps the income reason');
assert.deepEqual(F.nextMove(plan, unconfirmedIncome, {}), incomeUnavailable, 'nextMove keeps the income reason');

// Normal walks are untouched: the same advice without the stamp keeps its verdicts.
assert.equal(F.planStatus(advice(), {}).id, 'onPlan');
assert.notEqual(F.mission(advice({ sim: low }), {}, {}).status, 'unavailable');
assert.notEqual(F.nextMove(plan, advice({ sim: low }), {})?.id, 'unavailable');
// The infeasible path on a published walk is unchanged.
const infeasible = { kind: 'card-coverage', date: '2026-10-08', shortfall: null, label: 'Confirm the card-coverage opening.' };
assert.deepEqual(F.planStatus(advice({ mode: 'infeasible', infeasible }), {}),
  { id: 'infeasible', kind: 'card-coverage', date: '2026-10-08', shortfall: null, label: 'Confirm the card-coverage opening.', buffer: 500 });
assert.equal(F.mission(advice({ mode: 'infeasible', infeasible }), {}, {}).parts[0].id, 'infeasible');
console.log('sim-unavailable guard: withheld, numeric and infeasible Forecast verdicts');
