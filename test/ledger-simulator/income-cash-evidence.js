'use strict';

// #2480 and #2483. Invented receipts, a single known debit and no spending floor.
// Count cash independently. An opening of 100 plus 65 then less 200 first goes
// below zero on the 16th. Omit the receipt and the gap is 100, but an unknown
// receipt cannot establish either result.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const start = '2026-10-14', payday = '2026-10-15', billDay = '2026-10-16';
function plan(fields) {
  return {
    defaults: { targetBuffer: 0 }, startingCash: { amount: 100 },
    opening: { asOf: start, priorAsOf: '2026-10-09', representedEvents: [] },
    income: [{ id: 'pay', label: 'Invented pay', frequency: 'once', date: payday, confidence: 'confirmed', ...fields }],
    bills: [{ id: 'cost', label: 'Invented cost', frequency: 'once', date: billDay, amount: 200, confidence: 'confirmed' }],
    obligations: [], commitments: [], budget: { categories: [] },
  };
}
const walk = (p, opts) => F.simulate(p, start, { horizonDays: 6, weeklyVariable: 0, ...opts });
function held(w) {
  assert.deepEqual(w.min, { date: null, balance: null });
  assert.equal(w.ending, null);
  assert.equal(w.totals.bills, 200, 'the independent debit survives');
}

function proveIncomeAmounts() {
  const known = walk(plan({ amount: 65 }));
  assert.deepEqual(known.daily.map(d => d.balance), [100, 165, -35, -35, -35, -35]);
  assert.deepEqual(known.min, { date: billDay, balance: -35 });
  assert.equal(known.ending, -35);
  assert.equal(known.shortfall, 35);
  assert.equal(known.totals.income, 65);
  for (const input of [{ amount: '65' }, { amount: ' 65.00 ' }, { scenarioMonthly: { expected: '65' } }]) {
    assert.deepEqual(walk(plan(input)), known, 'event, weekly, daily and closing cash parity');
  }
  const zero = walk(plan({ amount: 0 }));
  assert.equal(zero.shortfall, 100);
  assert.deepEqual(walk(plan({ amount: '0' })), zero);
  for (const input of [{}, { amount: null }, { amount: '65x' }, { amount: ' ' }, { amount: false },
    { amount: [65] }, { amount: Infinity }, { amount: 65, scenarioMonthly: { expected: 'bad' } }]) {
    const sim = walk(plan(input), { viewDays: 3 });
    assert.equal(sim.status, 'unavailable');
    assert.equal(sim.shortfall, null);
    assert.equal(sim.totals.income, null);
    assert.equal(sim.knowledge.totals.income, null);
    held(sim);
    held(sim.knowledge);
  }
  const prior = walk(plan({}), { viewDays: 1 });
  assert.equal(prior.ending, 100, 'a later unknown cannot blank the independent first day');
  held(prior.knowledge);
  const shifted = walk(plan({}), { viewStart: billDay, viewDays: 2 });
  held(shifted);
  assert.equal(shifted.totals.income, 0, 'the later window has no income of its own');
  for (const opening of [100, 900]) {
    const p = plan({});
    p.startingCash.amount = opening;
    const advice = F.recommend(p, start, {});
    assert.deepEqual([advice.mode, advice.holds, advice.infeasible, advice.weekly],
      [null, null, null, null], 'no inferred gap or all-clear from a missing amount');
  }
  assert.equal(walk(plan({}), { disabled: ['pay'] }).shortfall, 100);
  assert.equal(walk(plan({ amount: 77 }), { incomeOverrides: { pay: '65' } }).shortfall, null);
  assert.equal(walk(plan({ amount: false }), { incomeOverrides: { pay: 65 } }).shortfall, 35);
  assert.equal(walk(plan({ amount: false, scenarioMonthly: { expected: '65' } })).shortfall, 35);
  for (const [adj, expected] of [[{ omit: true }, 100], [{ amount: 0 }, 100], [{ amount: 65 }, 35], [null, null]]) {
    assert.equal(walk(plan({}), { incomeOccurrenceAdjust: () => adj }).shortfall, expected);
  }
  for (const amount of ['65', true, NaN, -1]) {
    const sim = walk(plan({ amount: 65 }), { incomeOccurrenceAdjust: () => ({ amount }) });
    held(sim);
    assert.equal(sim.shortfall, null);
    assert.ok(sim.events.every(e => Number.isFinite(e.amount)));
  }
  assert.equal(walk(plan({ amount: 65 }), { incomeOccurrenceAdjust: () => ({ amount: null }) }).shortfall, 35);
  for (const amount of [false, 'bad', [], undefined]) {
    held(walk(plan({ amount })));
    assert.equal(walk(plan({ amount }), { incomeOccurrenceAdjust: () => ({ amount: 65 }) }).ending, -35);
    assert.equal(walk(plan({ amount }), { incomeOccurrenceAdjust: () => ({ omit: true }) }).ending, -100);
  }
  const early = plan({});
  early.opening.representedEvents.push({ id: 'pay', date: payday, effectiveAsOf: start, postedOn: start });
  assert.equal(walk(early).shortfall, 100, 'qualified deposit is already inside opening cash');
  assert.equal(walk(early, { keepRepresented: true }).shortfall, null);
  const omitted = plan({ date: start });
  omitted.opening.notReliedUponEvents = [{ id: 'pay', date: start, reason: 'same-day-inbound-unproven' }];
  assert.equal(walk(omitted).shortfall, 100, 'a deliberately excluded same-day receipt adds nothing');
  delete early.opening.representedEvents[0].postedOn;
  assert.equal(walk(early).shortfall, null, 'future key alone proves no receipt');
  const biweekly = { frequency: 'biweekly', anchor: payday, scenarioMonthly: { expected: '130' } };
  const recurring = plan({ frequency: 'biweekly', anchor: payday });
  const coverage = walk(recurring, { horizonDays: 20, viewDays: 3,
    incomeOccurrenceAdjust: (_, date) => date === payday ? { amount: 65 } : null });
  assert.equal(coverage.shortfall, 35, 'the adjusted first payday is known');
  held(coverage.knowledge);
  assert.equal(walk(plan(biweekly)).shortfall, 40, '130 monthly x 12 / 26 is 60');
  assert.equal(walk(plan({ ...biweekly, scenarioMonthly: { expected: true } })).shortfall, null);
}

function proveUnresolvedReceipt() {
  const p = plan({ amount: 65 });
  p.opening.incomeReconciliation = { status: 'unavailable', asOf: start,
    issues: [{ id: 'pay', date: payday, reason: 'posted-income-occurrence-unresolved' }] };
  const before = JSON.stringify(p);
  for (const opts of [{ viewDays: 3 }, { viewDays: 2, viewStart: payday }]) {
    const sim = walk(p, opts);
    assert.ok(sim.daily.every(d => d.balance === null));
    held(sim);
    held(sim.knowledge);
    assert.equal(sim.knowledge.events.find(e => e.kind === 'income').amount, 65, 'retain the schedule as evidence');
    assert.equal(sim.knowledge.status, 'unavailable');
    assert.equal(sim.knowledge.reason, sim.reason);
  }
  const recommendation = F.recommend(p, start, { viewDays: 3 });
  assert.equal(recommendation.knowledge.ending, null);
  held(recommendation.sim.knowledge);
  assert.equal(JSON.stringify(p), before);
  p.opening.incomeReconciliation = { status: 'ready', asOf: start, issues: [] };
  assert.equal(walk(p, { viewDays: 3 }).knowledge.ending, -35, 'resolved evidence restores the cash result');
}
function proveIncomeCashEvidence() {
  proveIncomeAmounts();
  proveUnresolvedReceipt();
}
module.exports = { proveIncomeCashEvidence };
if (require.main === module) {
  proveIncomeCashEvidence();
  console.log('Income cash evidence passed');
}
