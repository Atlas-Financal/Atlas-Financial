'use strict';
const assert = require('node:assert/strict');

// Bills audit of main 57cb421 (authorized figure movement): Balance After
// Deductions deducts the FULL assigned period bill load, and a row Forecast
// only assumes is inside the opening cash (settlement 'opening') prints
// 'in opening', never PAID. Frozen engines predate both.
//
// For frozen-engine comparisons this helper first PROVES each period
// publication on the current engine by its own identity —
//   periodBillLoad = every dated assigned row once (a settledInOpening
//   firstDue stub is a disclosure, not an assigned occurrence), and
//   balanceAfterDeductions = incomeTotal − periodBillLoad − budgetHold
//   (− the published Savings-item term) —
// then RESTORES the incumbent shape: opening rows back to PAID/remaining 0
// with the matching paid/remaining disclosure, and every BAD-family figure
// shifted back by exactly the bills the old opening exclusion dropped. The
// caller's deepEqual then verifies those restored values to the cent, so a
// wrong full load still fails. Cash closes, seeds and sweeps are not touched.
//
// A completed (lookback) period is the one exception: historical sealing
// rewrites an opening row to planned/unverified before publication, so the
// published rows no longer say which bills the old exclusion dropped. There
// the identity is still proved on the current engine, and the BAD-family
// figures are left out of the comparison on BOTH sides (pass the frozen
// engine's publication through `frozen`).
const PERIOD_PATH = /^\/(payPeriodViews|pastPeriodViews|defaultView\/calendarPeriods)\/\d+$/;
const cents = v => Math.round(Number(v) * 100);
const amountOf = row => Math.abs(Number(row.planned != null ? row.planned : row.amount) || 0);
const sameDayCashSources = new Set(['snapshot', 'cutover-walk', 'carry-forward']);
const BAD_FAMILY = ['periodBillLoad', 'afterBills', 'afterRemainingBills', 'afterHouseholdBudget',
  'balanceAfterDeductions', 'predictedEndingBalance', 'afterDebtRepayment', 'afterBigPurchases', 'projectedEnding'];
const LEFTOVER_FAMILY = ['afterBills', 'afterHouseholdBudget', 'afterDebtRepayment', 'afterBigPurchases'];

function omitLookbackBadFamily(period) {
  for (const key of BAD_FAMILY) delete period[key];
  // A completed period whose spending the observation cannot prove stamps its
  // placeholder household hold Unavailable (never a printed $0.00); frozen
  // engines predate that stamp, so it is left out on both sides like the BAD
  // family. The new stamp is proved in test-past-period-unknown-stays-unknown.js.
  delete period.budgetHoldTrust;
  // Likewise a completed period's income, after-bills and Balance After
  // Deductions trust: unproven planned income now reads estimated there, which
  // frozen engines predate. Proved in test-historical-pay-periods.js.
  for (const key of ['incomeTrust', 'afterBillsTrust', 'balanceAfterDeductionsTrust']) delete period[key];
  if (period.leftover && typeof period.leftover === 'object') for (const key of LEFTOVER_FAMILY) delete period.leftover[key];
  const terms = period.predictedEndingBalanceTerms;
  if (terms && typeof terms === 'object') { delete terms.assignedBills; delete terms.balanceAfterDeductions; }
  return period;
}

function oldOpeningExcluded(row, period) {
  if (row.settledInOpening === true || row.settlement === 'opening') return true;
  const settled = row.status === 'PAID' || row.settlement === 'represented';
  if (!settled || !period.openingAsOf || !row.date) return false;
  if (row.date < period.openingAsOf) return true;
  return row.date === period.openingAsOf && !sameDayCashSources.has(period.openingSource);
}

function restorePeriod(period) {
  const bills = Array.isArray(period.bills) ? period.bills : [];
  let dropped = 0;
  let assigned = 0;
  for (const row of bills) {
    // Item 12 (#1156): a completed period lists a carried occurrence as
    // history only; the current period counts it.
    if (!row || row.needsDate || row.carriedToCurrentPeriod === true) continue;
    if (row.settledInOpening !== true) assigned += cents(row.scheduledFeeAllowance
      ? row.scheduledFeeAllowance.periodCost : amountOf(row));
    if (row.settledInOpening !== true && oldOpeningExcluded(row, period)) {
      dropped += cents(row.scheduledFeeAllowance ? row.scheduledFeeAllowance.periodCost : amountOf(row));
    }
  }
  if (typeof period.periodBillLoad === 'number') {
    assert.equal(cents(period.periodBillLoad), assigned, 'BAD bill load is every assigned bill once');
    if (typeof period.balanceAfterDeductions === 'number' && typeof period.incomeTotal === 'number'
        && typeof period.budgetHold === 'number') {
      const item = period.predictedEndingBalanceTerms && typeof period.predictedEndingBalanceTerms.savingsItemSpending === 'number'
        ? cents(period.predictedEndingBalanceTerms.savingsItemSpending) : 0;
      assert.equal(cents(period.balanceAfterDeductions),
        cents(period.incomeTotal) - assigned - cents(period.budgetHold) - item,
        'BAD = income − assigned bills − household hold');
    }
  }
  if (period.lookback === true) {
    // A completed period the observation cannot cover publishes its Other
    // income unobserved (amount null, unavailable; #1077), never a $0 sum of
    // nothing. Frozen engines predate the stamp and publish 0 there. Prove the
    // stamp concretely on the current engine, then restore the frozen shape
    // for that period only: every covered lookback period, and every listed
    // item, is still compared exactly. An unobserved period with an observed
    // credit has no frozen equivalent this helper can restore, so it fails
    // loudly here instead of being skipped.
    // Proved independently in test-past-other-income-unobserved.js.
    const other = period.otherIncome;
    if (other && typeof other === 'object' && other.unavailable === true) {
      assert.equal(other.amount, null, 'unobserved Other income is null, never 0');
      assert.deepEqual(other.items, [], 'an unobserved period with listed credits has no frozen equivalent');
      period.otherIncome = { amount: 0, items: [] };
    }
    return omitLookbackBadFamily(period);
  }
  // Opening rows: incumbent printed PAID with remaining 0.
  let openingRemaining = 0;
  let openingPaid = 0;
  for (const row of bills) {
    if (!row || row.settlement !== 'opening' || row.status !== 'in opening') continue;
    assert.notEqual(row.glanceKind, 'paid', 'an opening row is never shown paid');
    openingRemaining += cents(row.remaining || 0);
    openingPaid += cents(row.movement != null ? Math.abs(row.movement) : amountOf(row));
    row.status = 'PAID';
    row.glanceKind = 'paid';
    row.remaining = 0;
  }
  if (typeof period.remainingBills === 'number') period.remainingBills = (cents(period.remainingBills) - openingRemaining) / 100;
  if (typeof period.paidBills === 'number') period.paidBills = (cents(period.paidBills) + openingPaid) / 100;
  if (!dropped) return period;
  const back = v => typeof v === 'number' ? (cents(v) + dropped) / 100 : v;
  if (typeof period.periodBillLoad === 'number') period.periodBillLoad = (cents(period.periodBillLoad) - dropped) / 100;
  for (const key of BAD_FAMILY.filter(k => k !== 'periodBillLoad')) {
    if (Object.hasOwn(period, key)) period[key] = back(period[key]);
  }
  if (period.leftover && typeof period.leftover === 'object') {
    for (const key of LEFTOVER_FAMILY) {
      if (Object.hasOwn(period.leftover, key)) period.leftover[key] = back(period.leftover[key]);
    }
  }
  const terms = period.predictedEndingBalanceTerms;
  if (terms && typeof terms === 'object') {
    if (typeof terms.assignedBills === 'number') terms.assignedBills = (cents(terms.assignedBills) - dropped) / 100;
    if (Object.hasOwn(terms, 'balanceAfterDeductions')) terms.balanceAfterDeductions = back(terms.balanceAfterDeductions);
  }
  return period;
}

function walkPeriods(advice, fn) {
  const copy = JSON.parse(JSON.stringify(advice));
  const visit = (node, path) => {
    if (Array.isArray(node)) { node.forEach((child, i) => visit(child, path + '/' + i)); return; }
    if (!node || typeof node !== 'object') return;
    if (PERIOD_PATH.test(path)) fn(node);
    for (const key of Object.keys(node)) visit(node[key], path + '/' + key);
  };
  visit(copy, '');
  return copy;
}

// Current engine: prove, then restore (returns a deep JSON copy).
// Fields main predates are proved empty and removed (forecast-authorized-additions).
module.exports = function restoreLegacyBadFamily(advice) {
  return require('./forecast-authorized-additions').withoutAuthorizedAdditions(walkPeriods(advice, restorePeriod));
};
// Frozen engine: only the lookback BAD-family omission (returns a deep copy).
module.exports.frozen = function frozenLegacyBadFamily(advice) {
  return walkPeriods(advice, period => { if (period.lookback === true) omitLookbackBadFamily(period); });
};

// Savings-only yearly costs (owner direction, #2121): a savings-funded yearly
// cost (home insurance) is never a Bills row in the next-pay-period view or a
// week view. Frozen engines still list it there. This adapter PROVES the new
// rule on the current publication (no such row in any of those lists) and
// then restores the frozen publication to it, no further:
//   - only the listed savings-only rows are removed, from those lists only,
//     and each must be present in the frozen list and absent from the
//     current one; every other row (an ordinary bill, commitment or income
//     row) is left alone and still compared exactly;
//   - the running figures below the Bills total (afterBills, afterHouseholdBudget,
//     afterDebtRepayment, afterBigPurchases) move together by EXACTLY the part of
//     the removed cost the frozen total charged: the row cost less what the
//     published Savings backing says is already saved for that occurrence
//     (nothing saved: the whole cost; fully saved: nothing). Hand arithmetic
//     from the published backing, never read back from the figures themselves.
// The counts say how many views moved (charged) and how many listed the row
// with nothing to charge (listedOnly), so a caller can prove both ran.
const SAVINGS_ONLY_FAMILY = ['afterBills', 'afterHouseholdBudget', 'afterDebtRepayment', 'afterBigPurchases'];
module.exports.savingsOnlyShifts = { charged: 0, listedOnly: 0, rowsRemoved: 0 };
module.exports.frozenWithoutSavingsOnlyBills = function frozenWithoutSavingsOnlyBills(frozen, current, ids) {
  const gone = new Set(ids);
  const out = JSON.parse(JSON.stringify(frozen));
  const pairs = [['nextPeriodView', out.nextPeriodView, current.nextPeriodView]];
  assert.equal((out.weekViews || []).length, (current.weekViews || []).length, 'same week views');
  (out.weekViews || []).forEach((view, i) => pairs.push(['weekViews/' + i, view, current.weekViews[i]]));
  for (const [name, old, now] of pairs) {
    if (!old || !now) { assert.equal(!!old, !!now, name + ': the same views exist'); continue; }
    assert.ok(!now.bills.some(row => gone.has(row.id)), name + ': no savings-only cost is a Bills row');
    const removed = old.bills.filter(row => gone.has(row.id) && row.kind !== 'income');
    old.bills = old.bills.filter(row => !removed.includes(row));
    module.exports.savingsOnlyShifts.rowsRemoved += removed.length;
    const items = (current.savingsFunding && current.savingsFunding.backing && current.savingsFunding.backing.items) || [];
    const charged = removed.reduce((sum, row) => {
      const item = items.find(i => i.id === row.id && i.date === row.date);
      assert.ok(item, name + ': Savings backing lists the removed cost ' + row.id);
      return sum + Math.max(0, cents(amountOf(row)) - cents(item.saved || 0));
    }, 0);
    const moved = SAVINGS_ONLY_FAMILY.map(key => cents(now[key]) - cents(old[key]));
    assert.ok(moved.every(d => d === moved[0]), name + ': the running figures move together: ' + moved);
    assert.equal(moved[0], charged, name + ': the figures move by the unsaved part of the removed cost');
    if (moved[0] !== 0) module.exports.savingsOnlyShifts.charged++;
    else if (removed.length) module.exports.savingsOnlyShifts.listedOnly++;
    for (const key of SAVINGS_ONLY_FAMILY) if (typeof old[key] === 'number') old[key] = (cents(old[key]) + moved[0]) / 100;
  }
  return out;
};
