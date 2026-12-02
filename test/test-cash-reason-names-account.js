'use strict';
// Bug hunt finding 5: with both chequing balances stale, the Cash needed sheet
// printed the same sentence twice with nothing to tell the two apart. Forecast
// publishes one reason per account with its account label, so a page can tell
// them apart. Reason codes, wording of the sentence and which figures are
// withheld are unchanged. The previous Budget page's Cash needed sheet (which
// printed the label under each reason) was removed with that page (C1 S7); the
// published reasons it drew from are what is asserted. Entirely invented data.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const H = require('./acceptance/harness');

const SENTENCE = 'This chequing balance is not current for the proposal date.';
// Both chequing rows carry the opening's date, not the proposal day's, so both accounts publish a stale
// reason: exactly the repeated-sentence case. The acceptance world's balances have not moved since the
// opening, so today's reading now dates them (#1769); the rows are put back to the opening's date here, the
// state a balance no reading has confirmed is in.
function reasons(unconfirmed = true) {
  const w = H.baseWorld();
  const { data, error } = H.dataOf(w); assert.equal(error, null);
  const o = data.liveOverlay;
  if (unconfirmed) for (const row of data.plan.startingCash.breakdown) {
    if (['chequing-a', 'chequing-b'].includes(row.id)) row.evidenceDate = o.historicalOpeningAsOf;
  }
  const advice = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals,
    operatingPlan: o.operatingPlan, observedCash: o.observedCash });
  const current = advice.payPeriodViews.find(p => p.timelineRole === 'current');
  return { advice, failures: (current.fromTodayFunding.evidenceFailures || []) };
}

// #1769, stated by hand: an unchanged chequing balance is dated by today's reading, so the acceptance world as served
// (no row put back) publishes no stale reason at all.
assert.equal(reasons(false).failures.filter(f => f.code === 'cash-account-stale').length, 0,
  '#1769: a chequing balance today’s reading confirms unchanged publishes no stale reason');
const both = reasons();
const stale = both.failures.filter(f => f.code === 'cash-account-stale');
assert.equal(stale.length, 2, 'Forecast publishes one stale reason per chequing account');
assert.equal(new Set(stale.map(f => f.accountLabel)).size, 2, 'each reason carries a different account label');
assert.ok(stale.every(f => typeof f.accountLabel === 'string' && f.accountLabel.length > 0), 'each account label is a non-empty name');
assert.ok(stale.every(f => f.message === SENTENCE), 'the reason sentence is unchanged');
console.log('Cash needed reasons name the account behind each one: passed');
