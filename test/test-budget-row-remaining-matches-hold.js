'use strict';
// A household Budget category row's published Remaining is the remainder the from-today household hold uses
// (heldRemainder): one rule, no second calculation. A page prints Forecast's `remaining` field and computes
// nothing; this suite drives the real chain, Forecast.recommend, and checks the published row. (The previous
// Budget page's print of that field was removed with the page, C1 S7; a null remaining is what a page must print
// as no Remaining.)
//
// Invented worlds, each worked by hand (card world: Bills 500, card minimum 25, one Groceries allowance of 150
// with a 75 weekly figure; a purchase of 80 on the card; the from-today figure is 500 - reserve - remainder - 25):
//   1 proved prior-period refund. An independent current purchase of 80 and a refund of 120: spent 80 - 120 = -40, hold = max(150, -40) = 150,
//     held remainder = min(150, 150 - (-40)) = 150. The row used to print planned - spent = 190. Refund 105:
//     spent -25, remainder 150 (it printed 175). A refund of exactly 80 nets spent to 0: remainder 150.
//   3 normal rows. No refund: spent 80, remainder 150 - 80 = 70. Refund 30: spent 50, remainder 100.
//     Both are unchanged by this change. An overspent row (a purchase of 200, plan 150): spent 200, hold 200,
//     held remainder 0, but the row keeps printing the signed planned - spent = -50 and Over 50: the page reads that
//     negative as Over, the fact the household needs, and this change does not decide otherwise.
//   2 negative-hold Other row. Fuel holds 150 untouched; Groceries has an explicit $0 monthly target, so it has no
//     row of its own and its current purchase 80 and covered refund 120 join Other spending: spent -40, no target, so its hold
//     is its net -40. It holds nothing (held remainder 0) and carries no plan, so the page prints no Remaining for
//     it: it is never printed as $0.00. Fuel prints its 150. Available now 500 - 80 - 150 - 25 = 245.
//   4 Other spending with no target, positive spend. Purchase 80 only: Other spent 80, hold 80, nothing printed
//     for Remaining. RP-BUDGET re-point, rule 3.7 (one Budget pot, deduction max(budgeted, spent)): Other is over its
//     0 plan by 80 and borrows 80 of Fuel's room, so Fuel holds and prints 150 - 80 = 70 (was 150); pot = max(150, 80)
//     = 150; available = 500 - reserve 80 - Fuel remainder 70 - 25 = 325 = 500 - pot - 25 (was 245, which counted
//     the 80 twice: once as card reserve and once inside Fuel's untouched 150). With a refund of 30: Other 50, Fuel
//     100, reserve 50, available 500 - 50 - 100 - 25 = 325 (was 275).
//   5 Other spending WITH a dated target of 100: a net refund into Other (spent -40) holds the 100 target: hold =
//     max(100, -40) = 100, held remainder 100, prints 100 (it printed 100 + 40 = 140); spent 50 prints 50; spent 80
//     prints 20; spent 130 is over plan and prints the signed 100 - 130 = -30.
// Identity tying the page to the hold, for the card world: available now = 500 - reserve - (the printed Remaining
// of every row, where the row prints one and is not over plan, plus the held remainder of an unprinted row,
// which is 0 for a negative hold) - 25.
// Mutant: restore planned - spent for the printed Remaining and the negative-Spent cases fail.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { world: aggregateWorld, run } = require('./fixtures/card-coverage-aggregate-world');
const world = (rows, opts) => {
  const w = aggregateWorld(rows, opts);
  // A group parent is a summary, not another bank-side movement.
  const parent = w.payload.transactions.find(tx => tx.id === 991000);
  if (parent) w.payload.accounts.find(account => account.id === parent.account_id).balance -= parent.amount;
  return w;
};

let checks = 0;
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };


const purchase = ['card', 80, null, 'purchase'];
const group = (original, amount) => [
  ['card', original[1] - amount, null, 'purchase', { id: 991000, is_group_parent: true }],
  [...original, { id: 991001, group_parent_id: 991000 }],
  ['card', -amount, null, 'refund', { id: 991002, group_parent_id: 991000 }],
];
const currentRefund = amount => group(purchase, amount);
const priorRefund = amount => [purchase, ...group(['card', amount, '2026-09-19', 'purchase'], amount)];
const secondPeriod = { asOf: '2026-10-04' };
const probeEdit = x => { x.data.plan.budget.categories = [
  { id: 'fuel', label: 'Fuel', class: 'essential', plannedPayday: 150, plannedWeekly: 75, confidence: 'confirmed' },
  { id: 'groceries', label: 'Groceries', class: 'essential', plannedMonthly: 0, confidence: 'confirmed' }]; };
const rowOf = (s, id) => s.period.householdBudget.find(r => r.id === id);
const cardWorld = (rows, opts, runner) => {
  const s = (runner || run)(world(rows, opts));
  return { s };
};
// The hold's remainder, worked from the published hold and spent by the stated rule (never from `remaining`).
const hold = (h, spent) => Math.max(0, Math.min(h, Math.max(0, h - spent)));

// A mutant copy of Forecast with the row's Remaining restored to planned - spent, and the same chain run on it.
const { readForecastSource } = require('./lib/engine-source');
const { CORE_ENGINE_PATHS, FORECAST_SCRIPT } = require('./lib/engine-scripts');
const SRC = readForecastSource();
const AUTHORITY = /function budgetRowRemaining\(row\) \{[\s\S]*?\r?\n  \}/;
assert.ok(AUTHORITY.test(SRC), 'budgetRowRemaining, the one authority for the printed Remaining, is found in forecast.js');
const mutantFile = path.join(os.tmpdir(), 'forecast-mutant-' + process.pid + '.js');
const mutatedSource = SRC.replace(AUTHORITY, 'function budgetRowRemaining(row) { return roundCent(row.planned - row.spent); }');
const mutantWithDependencies = CORE_ENGINE_PATHS.filter(file => path.basename(file) !== FORECAST_SCRIPT)
  .reduce((source, file) => source.replace("require('./" + path.basename(file, '.js') + "')",
    'require(' + JSON.stringify(path.join(__dirname, '..', file)) + ')'), mutatedSource);
fs.writeFileSync(mutantFile, mutantWithDependencies);
const Mutant = require(mutantFile);
const runMutant = x => {
  const observed = Live.fromObservation(x);
  const packet = observed.data.liveOverlay.currentPeriodActuals;
  const advice = Mutant.recommend(observed.data.plan, x.asOf, { debts: observed.data.debts, currentPeriodActuals: packet });
  const period = advice.payPeriodViews.find(p => p.role === 'active');
  return { observed, packet, advice, period, coverage: advice.cardPurchaseCoverage };
};

console.log('1. A proved prior-period refund: printed Remaining equals the current hold');
for (const [refund, spent, printed] of [[120, -40, 150], [105, -25, 150], [80, 0, 150]]) {
  const { s } = cardWorld(priorRefund(refund), secondPeriod);
  const row = rowOf(s, 'groceries');
  eq([row.spent, row.hold, row.remaining], [spent, 150, printed], 'refund ' + refund + ': published spent, hold, remaining');
  eq(row.remaining, hold(row.hold, row.spent), 'refund ' + refund + ': the published Remaining is the hold remainder');
  eq([s.coverage.reservedCash, s.period.fromTodayFunding.availableNow], [80, 500 - 80 - printed - 25],
    'refund ' + refund + ': available now 500 - reserve - the printed remainder - 25');
}

// RE-POINT (#2624, one pot, amendment 3.7): the pot holds the larger of all planned (150) and all spent (80 - 120 = -40), so 150. Fuel holds them and
// Other nothing. Other's hold read -40 before: 110 held in all, 40 too little while the period runs.
console.log('2. An Other row that got more back than it spent holds nothing (purchase and refund join Other): no Remaining printed, never $0.00');
{
  const { s } = cardWorld(priorRefund(120), { ...secondPeriod, edit: probeEdit });
  eq(s.period.householdBudget.map(r => [r.id, r.hold, r.spent, r.remaining]),
    [['fuel', 150, 0, 150], ['other-spending', 0, -40, null]], 'published rows');
  eq([s.coverage.reservedCash, s.period.fromTodayFunding.availableNow], [80, 500 - 80 - (150 + hold(0, -40)) - 25],
    'available now 500 - 80 - (150 + 0) - 25 = 245');
}

console.log('3. Normal rows and an overspent row are as before');
for (const [rows, spent, remaining, over] of [[[purchase], 80, 70, 0], [currentRefund(30), 50, 100, 0],
  [[['card', 200, null, 'purchase']], 200, -50, 50]]) {
  const { s } = cardWorld(rows);
  const row = rowOf(s, 'groceries');
  eq([row.spent, row.remaining, row.overspend], [spent, remaining, over], 'spent ' + spent + ': remaining ' + remaining);
  if (over === 0) eq(row.remaining, hold(row.hold, row.spent), 'within plan the printed Remaining is the hold remainder');
  else eq([row.hold, hold(row.hold, row.spent)], [200, 0], 'over plan the hold remainder is 0 while the row keeps the signed overspend');
}

console.log('4. Other spending with no target prints no Remaining');
// RP-BUDGET re-point (3.7): Fuel lends Other its overage; available = 500 - max(150, Other spent) - 25 = 325.
for (const [rows, otherSpent, available] of [[[purchase], 80, 325], [currentRefund(30), 50, 325]]) {
  const { s } = cardWorld(rows, { edit: probeEdit });
  const fuelHold = 150 - otherSpent;
  eq(s.period.householdBudget.map(r => [r.id, r.hold, r.spent, r.remaining]),
    [['fuel', fuelHold, 0, fuelHold], ['other-spending', otherSpent, otherSpent, null]], 'published rows (Fuel lent ' + otherSpent + ')');
  eq(rowOf(s, 'fuel').pooledRoomLent, otherSpent, 'Fuel lent exactly Other\'s overage (3.7)');
  eq(s.period.budgetHold, Math.max(150, otherSpent), 'pot = max(Σplanned 150, Σspent ' + otherSpent + ') (3.7)');
  eq(s.period.fromTodayFunding.availableNow, 500 - s.coverage.reservedCash - hold(rowOf(s, 'fuel').hold, 0) - hold(otherSpent, otherSpent) - 25,
    'available now 500 - reserve - (Fuel remainder + Other remainder 0) - 25');
  eq([s.coverage.reservedCash, s.period.fromTodayFunding.availableNow], [otherSpent, available], 'available now ' + available + ' = 500 - pot 150 - 25');
}

console.log('5. Other spending with a dated target of 100');
{
  // As world 2, plus a dated Other target of 100 (effective before the period), so Other carries a plan.
  const dated = x => { probeEdit(x); x.data.plan.budget.categories.push({ id: 'other-spend', label: 'Other spend', class: 'essential',
    plannedPayday: 100, plannedMonthly: null, targetEffectiveFrom: '2026-09-01', confidence: 'confirmed' }); };
  // [rows, Other spent, Other remaining, Other over]: net refund -40 holds the 100 target (it printed 100 + 40 = 140);
  // spent 50 leaves 50; spent 80 leaves 20; spent 130 is over by 30 and keeps the signed -30.
  for (const [rows, spent, remaining, over, opts] of [[priorRefund(120), -40, 100, 0, secondPeriod], [currentRefund(30), 50, 50, 0],
    [[purchase], 80, 20, 0], [[['card', 130, null, 'purchase']], 130, -30, 30]]) {
    const { s } = cardWorld(rows, { ...opts, edit: dated });
    const row = rowOf(s, 'other-spending');
    eq([row.planned, row.spent, row.remaining, row.overspend], [100, spent, remaining, over], 'Other published, spent ' + spent);
    if (over === 0) eq(row.remaining, hold(row.hold, row.spent), 'within plan: the hold remainder');
  }
}

console.log('6. Household totals do not move');
{
  const base = cardWorld(priorRefund(120), secondPeriod).s.period, again = cardWorld(priorRefund(120), secondPeriod).s.period;
  eq([base.budgetHold, base.fromTodayFunding.availableNow, base.balanceAfterDeductions],
    [again.budgetHold, again.fromTodayFunding.availableNow, again.balanceAfterDeductions], 'repeatable');
  eq([base.budgetHold, base.fromTodayFunding.availableNow], [150, 245], 'hold 150 and available now 245 are the hand-worked 150 and 500 - 80 - 150 - 25');
}

console.log('7. Mutant: planned - spent restored for the printed Remaining fails the negative-Spent cases');
{
  const s = runMutant(world(priorRefund(120), secondPeriod));
  const row = s.period.householdBudget.find(r => r.id === 'groceries');
  eq(row.remaining, 190, 'the mutant prints 190 on a 150 hold');
  assert.notEqual(row.remaining, hold(row.hold, row.spent), 'so the agreement checks above would fail'); checks++;
  const normal = runMutant(world([purchase]));
  eq(normal.period.householdBudget.find(r => r.id === 'groceries').remaining, 70, 'the mutant leaves a normal row alone: the cases above are what catch it');
  // And the same oversize case run against the mutant's own published row fails the agreement assertion.
  assert.throws(() => assert.equal(row.remaining, hold(row.hold, row.spent)), /Expected values to be strictly equal|AssertionError/); checks++;
}
try { fs.unlinkSync(mutantFile); } catch (e) { /* tmp cleanup only */ }
console.log('ok: ' + checks + ' checks');
