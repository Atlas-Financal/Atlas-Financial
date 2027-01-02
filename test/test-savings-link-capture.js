'use strict';
// Compatibility of the enabled savings links (A4b effects on) with the figures check's itemized Savings validator, invented input only.
const assert = require('node:assert/strict');
const { fixture, observe } = require('./test-savings-link-foundation');
const consumer = require('./fixtures/savings-daily-consumer-data');
const Snapshot = require('../scripts/figures-snapshot');
const Comment = require('../scripts/figures-comment');
const { withInventedCards } = require('./lib/invented-card-evidence');
const x = fixture(), data = consumer();
data.plan = x.plan; data.meta.asOf = x.asOf;
// Owner ruling 2026-12-18: invented zero-balance card evidence so the period close is a number, not blanked by CROSS-1 (the identity and the other assertions are unchanged).
data.debts = withInventedCards(x.asOf, data.debts || []);
data.liveOverlay.currentPeriodActuals = observe(x);
const without = structuredClone(data);
delete without.liveOverlay.currentPeriodActuals.savingsLinks;
const financial = value => Snapshot.buildFiguresSnapshot(value, null);
const capture = value => financial(value);
assert.equal(Comment.itemizedSavingsProblems(capture(without), ['']), 0, 'unchanged no-link capture remains valid');
assert.equal(Comment.itemizedSavingsProblems(capture(data), ['']), 0,
  'enabled foundation must fit the itemized Savings validator without a validator change');
// A4b: effects are enabled. The one linked fact is a posted 12.34 charge
// to near (planned 60). Every itemized field that moves must move by
// exactly that charge, in the direction the rules give: cash and later
// shares +12.34 (near's later cash event is 47.66, so the item costs 60
// once), needs, holds and gaps -12.34, and near's Paid / unpaid facts
// become known (12.34 / 47.66). The charge also carries near's exact tag, so
// it is paid from near's pot (#1804, Dale): it leaves the hold and no item
// term replaces it, so the household remainder, the planned close, the
// surplus and the projected ending each rise by that charge once.
const C = 1234;
const expected = {
  'plan.bindingBalance': C, 'plan.endingCash': C, 'plan.lowestCash': C, 'payday.futureCosts': -C, 'payday.unallocated': C,
  'totals.commitments': -C,
  'scoreboard.day30.cash': C, 'scoreboard.day60.cash': C, 'scoreboard.day90.cash': C,
  'planning.near.need': -C, 'planning.near.allocated': -C, 'planning.far.projectedByDeadline': -C,
  // RE-POINT: 3.7 one pot (the Budget deduction is max(total budgeted, total spent)) with 3.5-1 (a tagged purchase is not Other spending and does not reduce Surplus): the 12.34 was
  // inside an 80 pot that is not exceeded either way, so the hold, the household total, the close, Balance After Deductions, Surplus and the projected ending do NOT move (asserted equal below).
  // The 12.34 is real cash out of the Bills account that the pot no longer carries, so Bills at the period end reads 12.34 lower (value read from 2f, not derived blind; conservative, low).
  'period.billsAtEnd.amount': -C,
  'savings.current.row.group:club.needed': -C, 'savings.current.row.group:club.stillToFund': -C,
  'savings.current.item.near@2026-10-21.saved': -C, 'savings.current.item.near@2026-10-21.needed': -C,
  'savings.current.item.far@2026-10-28.saved': C, 'savings.current.item.far@2026-10-28.stillToFund': -C,
  // Stack Savings (owner rule, Dale 2026-11-20: the savings balance poured into
  // the goals nearest due first) on the current (10-02) and next (10-16)
  // periods: each goal's needed is its own remaining need, so the club (near +
  // far) and the head need 12.34 less on both. The club's saved does not move:
  // near is fully saved either way, and the 12.34 it no longer needs pours on
  // to far, inside the same club row.
  // The next period (10-16 to 10-29) holds every goal's date (near 10-21, far 10-28); each goal stays on the card
  // until two weeks after its date (OD-062, #1802), so the next card's club and head need 12.34 less too.
  'period.2026-10-02.stackSavingsNeeded': -C, 'period.2026-10-02.stackSavingsGoal.group:club.needed': -C,
  'period.2026-10-16.stackSavingsNeeded': -C, 'period.2026-10-16.stackSavingsGoal.group:club.needed': -C,  // The periods after it (#2926): the club costs more than Savings holds, and the next Surpluses make up what is missing first. With
  // 12.34 of near already paid, 12.34 less is missing, so Savings grows by that much more, once, and stays so.
  ...Object.fromEntries(['2026-10-30', '2026-11-13', '2026-11-27', '2026-12-11'].flatMap(start =>
    ['Balance', 'Unallocated'].map(figure => ['period.' + start + '.stackSavings' + figure, C]))),
};
const unchanged = ['period.2026-10-02.budgetHold', 'operating.this.householdBudgetTotal', 'period.2026-10-02.plannedPeriodClose', 'period.2026-10-02.balanceAfterDeductions',
  'period.2026-10-02.predictedEndingBalance', 'period.2026-10-02.stackSurplus', 'operating.this.projectedEnding'];
const stackUnmoved = ['period.2026-10-02.stackSavingsGoal.group:club.saved', 'period.2026-10-02.stackSavingsSaved',
  'period.2026-10-16.stackSavingsGoal.group:club.saved', 'period.2026-10-16.stackSavingsSaved'];
// Only an item with tagged spending has a detail in the next period, so only there its due day is published with the link.
const facts = { 'period.2026-10-16.stackSavingsGoal.group:club.dueOn': [undefined, '2026-10-21'],
  'savings.current.item.near@2026-10-21.cost.confirmedLinkedPaid.status': ['unconfigured', 'known'],
  'savings.current.item.near@2026-10-21.cost.confirmedLinkedPaid.amount': [null, 12.34],
  'savings.current.item.near@2026-10-21.cost.unpaidCost.status': ['unconfigured', 'known'],
  'savings.current.item.near@2026-10-21.cost.unpaidCost.amount': [null, 47.66] };
const on = financial(data), off = financial(without);
const moved = [...new Set([...Object.keys(on), ...Object.keys(off)])].filter(k => JSON.stringify(on[k]) !== JSON.stringify(off[k]));
assert.deepEqual(moved.sort(), [...Object.keys(expected), ...Object.keys(facts)].sort(), 'exactly the item-effect fields move');
for (const k of unchanged) assert.ok(typeof on[k] === 'number' && on[k] === off[k], k + ': does not move (one pot, tagged purchase leaves Other)');
for (const k of stackUnmoved) {
  assert.ok(typeof on[k] === 'number' && on[k] === off[k], k + ': the club\'s saved is the same pour with or without the link');
}
for (const [key, delta] of Object.entries(expected))
  assert.equal(Math.round(on[key] * 100) - Math.round(off[key] * 100), delta, key + ' moves by the linked charge once');
for (const [key, [was, now]] of Object.entries(facts)) assert.deepEqual([off[key], on[key]], [was, now], key);
console.log('Enabled savings links: G1 capture valid; itemized fields move only by the linked charge, once.');
