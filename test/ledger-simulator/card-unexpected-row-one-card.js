'use strict';

const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');

// Owner rule (Dale): never blank. One unexpected posted row on one pay-down-only
// card withholds that card's own Credit row (To confirm), never the whole
// forecast: Budget targets, Surplus, payday allocation and Savings keep
// publishing. The row is still classified as unexpected; only the reach of the
// withhold is narrowed. Every figure below is an invented literal (cents or
// dollars), written from the invented household, not read back from Forecast:
// the invented row is 12.34, so the Household budget hold, and so Surplus,
// moves by exactly that amount against the control reading.
// The control Surplus keeps the unpaid minimums (OD-088): pay 2,314.42 − kiln 65.76 − bell 13.14 − card
// minimum 34.37 − second minimum 11.03 − line minimum 80.90 − hold 481.39 = 1,627.83. The day-0 groceries
// (2.11 and 2.12) are already in that hold and do not cancel those minimums. Ruling E had published 1,632.06.
// Amendments 3.8 and 3.7 govern the Surplus figures below, hand-figured: 3.8 (one card, one hold) replaced
// the OD-088 part that held each minimum beside the purchase, so the control Surplus is pay 2,314.42 − kiln 65.76 − bell 13.14 −
// (34.37 − 2.11) − (11.03 − 2.12) − line minimum 80.90 − hold 481.39 = 1,632.06; and 3.7 (the deduction is max(total budgeted, total
// spent)) leaves the 481.39 hold unchanged when the invented 12.34 row is spent inside it, so Surplus stays 1,632.06.
const SEED = 73, DAY = 3;
const UNEXPECTED = 'coverage-pay-down-card-activity-unexpected';
const ROW = { id: 774001, key: 'manual', cents: 1234, payee: 'Invented merchant' };

async function read(rows) {
  const shaped = rows.map(row => ({ ...row, when: DAY, sync: DAY }));
  const event = { start: DAY, rows: shaped, entries: shaped.map(({ id, key, cents }) => ({ id, key, cents, day: DAY })) };
  const observed = await observation(SEED, DAY, [event], undefined, world(SEED, DAY, [event]));
  assert.ok(observed.qualified, 'the invented reading qualifies');
  const data = observed.data;
  const opts = F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null });
  const advice = F.recommend(data.plan, data.meta.asOf, opts);
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  const goals = F.savingsItemLedger(data.plan, data.meta.asOf, opts).items
    .map(item => [item.goalKey, item.spent?.cents ?? null, item.net?.cents ?? null]);
  return { advice, view, summary: view.stackSummary, goals };
}
const line = (state, id) => state.summary.credit.lines.find(row => row.id === id);
const dollars = value => Math.round(value * 100);

async function proveOneUnexpectedCardRowKeepsBudget() {
  // Case B, the control: no unexpected row. Nothing is withheld and no card is To confirm.
  const control = await read([]);
  assert.equal(control.advice.cardPurchaseCoverage.status, 'ready');
  assert.equal(control.advice.cardPurchaseCoverage.unconfirmedCards, undefined, 'B: no card is To confirm');
  assert.deepEqual(control.advice.cardPurchaseCoverage.issues, [], 'B: no coverage issue');
  // 3.8: 2,314.42 − 65.76 − 13.14 − 32.26 − 8.91 − 80.90 − 481.39 = 1,632.06.
  assert.equal(dollars(control.summary.surplus.amount), 163206, 'B: Surplus');
  assert.equal(dollars(control.view.billsAccountPeriodBalance.amount), 590914, 'B: Bills close');
  assert.equal(dollars(control.advice.paydayAllocation.available), 896779, 'B: payday allocation');
  assert.equal(control.advice.paydayAllocation.weeklyCap, 1235, 'B: weekly cap');
  assert.equal(dollars(control.summary.savings.totals.balance), 407676, 'B: Savings balance');
  assert.equal(dollars(control.advice.paydayAllocation.extraDebt.allocated), 17445, 'B: extra debt');

  // Case A: one posted, uncategorised positive row on the pay-down-only manual card.
  const spent = await read([ROW]);
  const coverage = spent.advice.cardPurchaseCoverage;
  assert.equal(coverage.status, 'ready', 'A: the coverage is not withheld as a whole');
  assert.deepEqual(coverage.issues, [], 'A: no whole-coverage issue');
  assert.deepEqual(coverage.unconfirmedCards,
    [{ cardId: 'mbna', codes: [UNEXPECTED], periods: ['2026-10-09'], carried: false }],
    'A: the row is still unexpected, only for its own card, and keyed to the current pay period');
  assert.equal(dollars(coverage.reservedCash), 1657, 'A: the card reserve still publishes (4.23 + the invented 12.34)');
  const mbna = line(spent, 'mbna');
  assert.deepEqual([mbna.stillToPayBack.amount, mbna.stillToPayBack.trust, mbna.stillToPayBack.reasons],
    [null, 'unavailable', ['card-activity-unexpected']], 'A: that card\'s Credit row reads To confirm');
  assert.equal(mbna.targetCovered.value, 'unknown', 'A: and its covered flag is unknown');
  // Budget targets, Surplus, payday allocation and every Savings item keep publishing.
  assert.equal(spent.summary.surplus.trust, 'estimated', 'A: Surplus keeps its tag');
  assert.ok(!spent.view.operatingPlanUnavailable, 'A: the operating plan is not withheld');
  assert.ok(!spent.advice.cardCoverageUnavailable, 'A: no whole-page card hold');
  // 3.7: the 12.34 is spending inside the unused one-pot budget, so the planned Bills close and the Budget hold do not rise by it.
  assert.equal(dollars(spent.view.billsAccountPeriodBalance.amount), 590914, 'A: Bills close publishes unchanged, the invented 1234 sits inside the one pot (3.7)');
  assert.equal(dollars(spent.view.budgetHold), 48139, 'A: Budget hold is the full budget; the invented row sits inside it (3.7)');
  assert.deepEqual(spent.view.householdBudget.map(row => [row.id, dollars(row.spent)]),
    [['groceries', 1033], ['fuel', 0], ['household', 0], ['pets', 0], ['restaurants', 0], ['other-spending', 1234]],
    'A: Budget targets still publish with the row where the ledger put it');
  assert.equal(dollars(spent.advice.paydayAllocation.available), 896779, 'A: payday allocation publishes');
  // Amendment 3.3 item 4: no spending permission from unidentified evidence, unchanged and strict. The weekly cap and the spend
  // allowance are spending permission and this row is still an unidentified (unexpected) card row, so both are withheld (a dash) while Surplus,
  // Budget and Savings publish.
  assert.equal(spent.advice.paydayAllocation.weeklyCap, null, 'A: weekly cap is withheld, it is spending permission (3.3(4))');
  assert.equal(spent.advice.paydayAllocation.protectedPath.status, 'calculated', 'A: the protected path publishes');
  assert.equal(spent.advice.paydayAllocation.supportedAllowance, null, 'A: spend allowance is withheld, it is spending permission (3.3(4))');
  assert.equal(dollars(spent.summary.savings.totals.balance), 407676, 'A: Savings balance publishes');
  // #1877 lane S3 (Dale: the item counts only what money tags to it): this row is uncategorised and needs confirming but
  // carries no Savings tag, so it neither counts toward an item nor withholds it. Each item's tagged Spent stays the known
  // zero the control reads. (This replaces the #2249 fail-closed expectation for an untagged row.) Every other figure above
  // still publishes. The literals are invented kite and loom items with nothing tagged.
  assert.deepEqual(control.goals.map(([goal, spentCents]) => [goal, spentCents]),
    [['commitment:kite', 0], ['commitment:loom', 0]], 'B: with no row, each Savings item publishes a known zero Spent');
  assert.deepEqual(spent.goals.map(([goal, spentCents]) => [goal, spentCents]),
    [['commitment:kite', 0], ['commitment:loom', 0]], 'A: an untagged row leaves each item\'s known zero Spent');

  // Case C: the one card's row changes nothing on any other card.
  for (const other of ['travelvisa', 'cashback', 'heloc', 'tdcc', 'triangle']) {
    assert.deepEqual(line(spent, other), line(control, other), 'C: ' + other + ' is unchanged by the other card\'s row');
  }
  const names = card => spent.view.householdBudget.flatMap(row => row.recon || [])
    .filter(tx => tx.cardPurchaseCoverage && tx.cardPurchaseCoverage.status === card);
  assert.ok(names('awaiting-coverage').length > 0, 'C: other cards\' purchases are still awaiting coverage, not To confirm');
  assert.deepEqual(names('unconfirmed').map(tx => dollars(tx.amount)), [1234], 'C: only the invented row itself is To confirm');

  // Case D: the same row, categorised and reviewed, is sorted spending, so it cannot belong to a Savings item and the
  // known zero Spent returns for both items.
  const sorted = await read([{ ...ROW, label: 'Groceries' }]);
  assert.deepEqual(sorted.goals.map(([goal, spentCents]) => [goal, spentCents]), [['commitment:kite', 0], ['commitment:loom', 0]],
    'D: a categorised, reviewed row leaves each Savings item\'s Spent a known zero');
  // Case E: the same categorised row left unreviewed (the provider has not marked it reviewed) is untagged too: still a known zero.
  const unreviewed = await read([{ ...ROW, label: 'Groceries', raw: { status: 'cleared' } }]);
  assert.deepEqual(unreviewed.goals.map(([goal, spentCents]) => [goal, spentCents]), [['commitment:kite', 0], ['commitment:loom', 0]],
    'E: an unreviewed untagged row neither counts nor withholds (the tag is the trigger)');

  // Ruling D221: an unexpected PURCHASE on a card without a feed is inside the one Budget pot; interest is not. With
  // Amendment 3.7 (the deduction is max(total budgeted, total spent)) the invented 12.34 is spent inside the unused
  // 481.39, so Surplus stays 1,632.06. Extra debt is never above the control's 174.45.
  assert.equal(dollars(spent.summary.surplus.amount), 163206, 'A: Surplus publishes unchanged (the invented 1234 is inside the one pot, 3.7)');
  const extra = spent.advice.paydayAllocation.extraDebt.allocated;
  assert.ok(Number.isFinite(extra) && dollars(extra) <= 17445, 'A: extra debt is a number, never above the control\'s 174.45');
  assert.ok(dollars(extra) >= 16211, 'A: extra debt is not below 162.11 (174.45 less the invented 12.34): the purchase is not taken a third time');
}

module.exports = { proveOneUnexpectedCardRowKeepsBudget };
