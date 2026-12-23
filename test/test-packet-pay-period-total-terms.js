'use strict';
// The assistant packet's pay-period totals reconcile to the cent from their
// published terms. `node test/test-packet-pay-period-total-terms.js`
//
// forecast.payPeriodTotals carries, for the current pay period and the next
// two, Balance After Deductions, the Stack surplus and the Bills ending
// balance, each with the terms Forecast already computed for it. The packet
// adds no calculation. A reader rebuilds every total from its terms with the
// formulas written out below, in this file, not read from the packet:
//   Balance After Deductions = periodIncome - assignedBills - householdBudgetHold
//     - savingsItemSpending - heldOutflowSpending - manualCardPaymentBeyondMinimum
//     - cardRepaymentAdjustment (signed: a minimum the card's own purchases already cover is
//       in the bills and comes back here; Amendment 3.8, OD-088 note: one card, one hold)
//   Stack surplus = income - bills - household - mortgage - credit - savingsItemSpending
//   Bills ending balance = observedCash + futureIncome - remainingBills
//     - householdRemaining - otherOutflows - additionalCardCash
// Budget is one pot, the larger of total budgeted and total spent (Amendment 3.7).
// An absent term is 0.
//
// Failure it detects: a published total a reader cannot rebuild from its
// terms; a live adjustment (held outflows, linked savings spending, a manual
// card payment beyond the minimum) left out of the terms; a figure more
// certain than the lead's ruling allows (new rows at most 'estimated'); the
// Bills ending balance published under a non-source card-coverage estimate
// (or withheld when the only basis is an unconfirmed card-payment source);
// the current period's total disagreeing with forecast.predictedEndingBalance.
// Release decision: any failure blocks.
//
// Invented worlds only (test/acceptance/harness.js and
// test/fixtures/card-coverage-aggregate-world.js). Every amount is written by
// hand. No household figure enters.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const Live = require('../scripts/live-plan.js');
const Assistant = require('../scripts/assistant-packet.js');
const { world: cardWorld } = require('./fixtures/card-coverage-aggregate-world');

const cents = n => Math.round(Number(n) * 100);
const t = (terms, k) => cents(terms[k] || 0);
const READER = {
  balanceAfterDeductions: x => t(x, 'periodIncome') - t(x, 'assignedBills') - t(x, 'householdBudgetHold')
    - t(x, 'savingsItemSpending') - t(x, 'heldOutflowSpending') - t(x, 'manualCardPaymentBeyondMinimum')
    - t(x, 'cardRepaymentAdjustment'),
  stackSurplus: x => t(x, 'income') - t(x, 'bills') - t(x, 'household') - t(x, 'mortgage') - t(x, 'credit')
    - t(x, 'savingsItemSpending') - t(x, 'unexplainedPostedCash'),
  billsEndingBalance: x => t(x, 'observedCash') + t(x, 'futureIncome') - t(x, 'remainingBills')
    - t(x, 'householdRemaining') - t(x, 'otherOutflows') - t(x, 'additionalCardCash'),
};

let passed = 0;
const red = [];
// Every check runs and is reported by name; any red one fails the file.
function check(name, fn) {
  try { fn(); passed += 1; console.log('  ok ' + name); }
  catch (error) { red.push(name); console.error('  RED ' + name + '\n' + error.stack); }
}

// The harness household: pay 1,400 on Oct 9, Groceries 300 + Eating out 100
// (hold 400), as of Oct 14. Optional: a 400 debit in a Mortgage category with
// no mortgage bill (held To confirm), and a 200 purchase carrying a Savings
// item's own tag (OD-062: the tag alone says so). Untagged, the same purchase
// is ordinary spending, whatever its category is linked to.
const MORTGAGE = 116, TRIP_TAG = 7001;
function householdWorld({ held = 0, item = false, untagged = false } = {}) {
  const w = H.baseWorld();
  w.categories.push({ id: MORTGAGE, name: 'Mortgage' });
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  if (held) w.transactions.push(H.lm({ date: '2026-10-12', amount: held, category: MORTGAGE, account: 'chequing-a', payee: 'Invented lender' }));
  if (item || untagged) {
    w.tags = [{ id: TRIP_TAG, name: 'Invented trip' }];
    w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
    w.savingsPool = { value: 1000 };
    const link = { goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
      effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };
    w.links = [item ? { tagId: TRIP_TAG, ...link } : { categoryId: 106, ...link }];
    w.transactions.push(H.lm({ date: '2026-10-12', amount: 200, category: 106, account: 'chequing-a', payee: 'Invented outfitter',
      ...(item ? { tagIds: [TRIP_TAG] } : {}) }));
  }
  return w;
}
const packetOfHousehold = w => Assistant.buildPacket({ data: H.dataOf(w).data, periods: null, questionsMarkdown: '' });
const packetOfCard = (rows, opts) => Assistant.buildPacket({
  data: Live.fromObservation(cardWorld(rows, opts)).data, periods: null, questionsMarkdown: '' });
const MBNA = { card: 'mbna', payDownOnly: ['mbna', 'triangle'] };
const totals = p => p.forecast.payPeriodTotals;

// Every published figure in every period rebuilds from its own terms, carries
// at most 'estimated', and every withheld one names a reason.
function reconciles(p) {
  const section = totals(p);
  assert.equal(section.status, 'ok');
  assert.equal(section.source, 'Forecast.payPeriodViews');
  assert.deepEqual(section.periods.map(row => row.offset), [0, 1, 2], 'the current and the next two pay periods');
  let published = 0;
  for (const period of section.periods) {
    for (const key of Object.keys(READER)) {
      const fig = period[key];
      if (fig.status !== 'ok') { assert.ok(typeof fig.reason === 'string' && fig.reason, `${key} withheld with a reason`); continue; }
      published++;
      assert.equal(READER[key](fig.terms), cents(fig.amount), `offset ${period.offset} ${key} rebuilds from its terms to the cent`);
      assert.equal(fig.trust, 'estimated', `offset ${period.offset} ${key} is at most estimated`);
    }
  }
  assert.ok(published >= 7, 'the check reached the published figures');
  assert.ok(!/"trust":"calculated"/.test(JSON.stringify(section)), 'no new row reads calculated');
  return section;
}

console.log('=== packet pay-period totals: every total rebuilds from its published terms ===');

check('control household: three periods, each total from income, bills and the household budget', () => {
  const p = packetOfHousehold(householdWorld());
  const s = reconciles(p);
  const [now, next, after] = s.periods;
  assert.deepEqual([now.role, now.periodStart, now.periodEnd, now.projected], ['current', '2026-10-09', '2026-10-22', false]);
  assert.deepEqual([next.role, next.periodStart, next.projected], ['next', '2026-10-23', true]);
  assert.deepEqual([after.periodStart, after.projected], ['2026-11-06', true]);
  // 1,400 - 0 - 400 = 1,000 in each period.
  for (const period of s.periods) {
    assert.equal(period.balanceAfterDeductions.amount, 1000);
    assert.deepEqual(period.balanceAfterDeductions.terms, { periodIncome: 1400, assignedBills: 0, householdBudgetHold: 400 });
    assert.equal(period.stackSurplus.amount, 1000);
  }
  // Forecast publishes the Bills ending balance for the current period only.
  assert.equal(now.billsEndingBalance.status, 'ok');
  for (const period of [next, after]) {
    assert.deepEqual(period.billsEndingBalance, { status: 'unavailable', reason: 'bills-ending-balance-current-period-only' });
  }
  // One figure, one home: the current period's total is the packet's own
  // forecast.predictedEndingBalance (only its tag is capped here).
  assert.equal(p.forecast.predictedEndingBalance.amount, now.balanceAfterDeductions.amount);
});

// [world, Budget hand figure, left hand figure, Budget still to spend]. Pay 1,400, no bills, budgeted 400.
for (const [label, options, household, left, toSpend] of [
  // Amendment 3.7: 400 out of Bills with no known purpose uses up the 400 pot: max(400, 400) = 400.
  ['400 of no known purpose stays inside the pot', { held: 400 }, 400, 1000, 0],
  // Past the pot it comes off once: max(400, 450) = 450.
  ['450 of no known purpose is 50 past the pot', { held: 450 }, 450, 950, 0],
  // Amendment 3.5: a goal purchase comes off nowhere, and uses none of the pot.
  ['a goal purchase comes off nowhere', { item: true }, 400, 1000, 400],
  ['a goal purchase beside a used-up pot', { held: 400, item: true }, 400, 1000, 0],
  // OD-062: with no tag the 200 is ordinary spending: max(400, 400 + 200) = 600.
  ['an untagged purchase is ordinary spending', { held: 400, untagged: true }, 600, 800, 0],
]) check('Budget is one pot: ' + label, () => {
  const s = reconciles(packetOfHousehold(householdWorld(options)));
  const { balanceAfterDeductions: bad, stackSurplus: surplus, billsEndingBalance: ending } = s.periods[0];
  assert.equal(bad.amount, left);
  assert.deepEqual(bad.terms, { periodIncome: 1400, assignedBills: 0, householdBudgetHold: household });
  assert.equal(surplus.amount, left);
  assert.deepEqual(surplus.terms, { income: 1400, bills: 0, household, mortgage: 0, credit: 0 });
  // Bills ending balance: 2,000 observed, already less what was spent, minus what is left to spend of the pot.
  assert.equal(ending.amount, 2000 - toSpend);
  assert.deepEqual(ending.terms, { observedCash: 2000, futureIncome: 0, remainingBills: 0, householdRemaining: toSpend,
    otherOutflows: 0, additionalCardCash: 0 });
});

check('the packet counts a qualified posted outflow in the Budget term only', () => {
  // Amendment 3.7: 27.75 stays inside the 400 pot (1,400 - 400 = 1,000); 427.75 is 27.75 past it (972.25).
  for (const [amount, household, left] of [[27.75, 400, 1000], [427.75, 427.75, 972.25]]) {
    const w = householdWorld();
    w.accounts.find(row => row.id === 'chequing-a').value -= amount;
    w.transactions.push(H.lm({ date: '2026-10-12', amount, category: 'Transfer', account: 'chequing-a',
      originalName: 'SEND E-TFR INVENTED' }));
    const [current] = reconciles(packetOfHousehold(w)).periods;
    assert.equal(current.stackSurplus.amount, left);
    assert.equal(current.stackSurplus.terms.household, household);
    assert.ok(!Object.hasOwn(current.stackSurplus.terms, 'unexplainedPostedCash'));
    assert.equal(current.balanceAfterDeductions.amount, left);
    assert.equal(current.balanceAfterDeductions.terms.householdBudgetHold, household);
    assert.ok(!Object.hasOwn(current.balanceAfterDeductions.terms, 'heldOutflowSpending'));
    assert.equal(current.billsEndingBalance.terms.householdRemaining, Math.round((household - amount) * 100) / 100);
  }
});

check('a manual card payment beyond the minimum is its own term', () => {
  const pay = amount => ['bills', amount, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }];
  const p = packetOfCard([pay(60)], MBNA);
  const s = reconciles(p);
  const bad = s.periods[0].balanceAfterDeductions;
  // 1,000 - 25 (the minimum) - 150 (groceries) - 35 (paid beyond it) = 790.
  assert.equal(bad.amount, 790);
  assert.deepEqual(bad.terms, { periodIncome: 1000, assignedBills: 25, householdBudgetHold: 150, manualCardPaymentBeyondMinimum: 35 });
  // This card has no purchase in the period, only its 400 opening debt, so none of the 60 pays anything the Budget
  // already counted (tech lead's ruling, 2026-12-22): 1,000 - 150 - 60 = 790. The old 825 left the extra 35 in.
  assert.equal(s.periods[0].stackSurplus.amount, 790);
  assert.deepEqual(s.periods[0].stackSurplus.terms, { income: 1000, bills: 0, household: 150, mortgage: 0, credit: 60 });
  assert.equal(p.forecast.predictedEndingBalance.amount, 790);
});

check('an unconfirmed card payment withholds the Bills ending balance, with the disclosure', () => {
  const purchase = ['card', 80, null, 'purchase'];
  const unconfirmedLeg = ['bills', 105, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' }];
  const s = totals(packetOfCard([purchase, unconfirmedLeg]));
  assert.equal(s.status, 'ok');
  assert.equal(s.trust, 'estimated');
  assert.equal(s.cardCoverageEstimate.basis, 'card-payment-destination-unconfirmed');
  const ending = s.periods[0].billsEndingBalance;
  assert.equal(ending.status, 'unavailable');
  assert.equal(ending.source, 'Forecast.billsAccountPeriodBalance');
  assert.equal(ending.cardCoverageEstimate.basis, 'card-payment-destination-unconfirmed');
  const serialized = JSON.parse(JSON.stringify(ending));
  assert.ok(typeof s.cardCoverageEstimate.reason === 'string' && s.cardCoverageEstimate.reason.length > 0);
  assert.equal(serialized.reason, s.cardCoverageEstimate.reason);
  assert.ok(!('amount' in ending) && !('terms' in ending), 'no amount and no terms');
  // The other totals stay published, estimated, and still rebuild. The unnamed payment comes off once, in full
  // (Amendment 3.3); the 80 purchase is in the 150 pot and covers the 25 minimum (3.8): 1,000 - 150 - 105 = 745.
  // RED, KNOWN (blank, cured after the switch): Forecast and the page say 745 for the current period, the packet withholds both,
  // because the 105 is published beside the terms (unassignedPayments) and scripts/assistant-packet.js copies terms only.
  const wanted = [745, 850, 850];
  for (const [i, period] of [...s.periods.entries()].reverse()) {
    for (const key of ['balanceAfterDeductions', 'stackSurplus']) {
      const fig = period[key];
      assert.equal(fig.status, 'ok', `offset ${period.offset} ${key} is published`);
      assert.equal(fig.amount, wanted[i]);
      assert.equal(fig.trust, 'estimated');
      assert.equal(READER[key](fig.terms), cents(fig.amount));
    }
  }
});

check('an unconfirmed card credit purpose serializes the reason for withholding the Bills ending balance', () => {
  const purchase = ['card', 80, null, 'purchase'];
  const credit = ['card', -30, null, 'credit',
    { payee: 'Invented credit', original_name: 'Invented credit', category_name: 'Payment, Transfer' }];
  const s = totals(packetOfCard([purchase, credit]));
  assert.equal(s.cardCoverageEstimate.basis, 'card-credit-purpose-unconfirmed');
  const ending = JSON.parse(JSON.stringify(s.periods[0].billsEndingBalance));
  assert.equal(ending.status, 'unavailable');
  assert.ok(typeof s.cardCoverageEstimate.reason === 'string' && s.cardCoverageEstimate.reason.length > 0);
  assert.equal(ending.reason, s.cardCoverageEstimate.reason);
  assert.ok(!Object.hasOwn(ending, 'amount') && !Object.hasOwn(ending, 'terms'));
});

check('an unconfirmed card-payment source publishes the Bills ending balance as estimated, while mixed unconfirmed rows still withhold it', () => {
  const purchase = ['card', 80, null, 'purchase'];
  const unsourcedReceipt = ['card', -105, null, 'credit',
    { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }];
  // Hand-computed: 500 Bills cash - 25 unpaid minimum - 150 household hold (80 reserved purchase + 70 left) = 325.
  const s = reconciles(packetOfCard([purchase, unsourcedReceipt]));
  assert.equal(s.trust, 'estimated');
  assert.equal(s.cardCoverageEstimate.basis, 'card-payment-source-unconfirmed');
  const ending = s.periods[0].billsEndingBalance;
  assert.equal(ending.status, 'ok');
  assert.equal(ending.trust, 'estimated');
  assert.equal(ending.source, 'Forecast.billsAccountPeriodBalance');
  assert.equal(ending.amount, 325);
  assert.equal(ending.cardCoverageEstimate.basis, 'card-payment-source-unconfirmed');
  for (const period of s.periods.slice(1)) {
    assert.deepEqual(period.billsEndingBalance, { status: 'unavailable', reason: 'bills-ending-balance-current-period-only' });
  }
  // Mixed basis (unconfirmed destination debit + unsourced receipt) still withholds Bills ending balance.
  const unconfirmedLeg = ['bills', 104.99, null, 'cash',
    { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' }];
  const mixed = totals(packetOfCard([purchase, unconfirmedLeg, unsourcedReceipt]));
  assert.equal(mixed.cardCoverageEstimate.basis, 'card-coverage-rows-unconfirmed');
  const mixedEnding = mixed.periods[0].billsEndingBalance;
  assert.equal(mixedEnding.status, 'unavailable');
  assert.equal(mixedEnding.cardCoverageEstimate.basis, 'card-coverage-rows-unconfirmed');
  assert.ok(!('amount' in mixedEnding) && !('terms' in mixedEnding), 'mixed basis withholds amount and terms');
});

async function checkPrintedSurplus() {
  const { loadStackPage } = require('./lib/budget-page-harness');
  for (const [options, expected] of [[{}, 1000], [{ held: 400, item: true }, 1000],
    [{ held: 450 }, 950], [{ held: 400, untagged: true }, 800]]) {
    // The same hand figures as above, as the page prints them.
    const { data } = H.dataOf(householdWorld(options));
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' });
    const current = totals(packet).periods.find(period => period.role === 'current');
    assert.equal(page.selectedKey(), current.periodStart);
    assert.equal(current.stackSurplus.status, 'ok');
    assert.equal(current.stackSurplus.amount, expected);
    const printed = /data-source="stackSummary\.surplus\.amount">([^<]+)</.exec(page.blockHtml('waterfall'));
    assert.ok(printed, 'selected waterfall renders the surplus amount');
    assert.equal(printed[1], '+$' + current.stackSurplus.amount.toLocaleString('en-CA'));
  }
}

checkPrintedSurplus().then(() => {
  console.log(`packet pay-period total terms: ${passed} checks and printed surplus parity passed`);
  assert.deepEqual(red, [], 'every check passes');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
