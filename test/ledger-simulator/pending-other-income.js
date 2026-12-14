'use strict';

// Unscheduled credits cannot fund Budget before posting. The bank opening
// is fixed independently of today's stock so the posted receipt counts once.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

async function provePendingOtherIncome() {
  for (const [label, pending, posted] of [
    ['no credit', false, 0], ['pending only', true, 0], ['dropped', false, 0],
    ['pending plus posted', true, 50], ['changed final', true, 49.95], ['posted only', false, 49.95],
  ]) {
    const w = H.baseWorld('2026-10-20');
    w.categories.push({ id: 111, name: 'Other Income', is_income: true });
    w.planPatch = plan => {
      plan.opening = { asOf: '2026-10-09', representedEvents: [] };
      plan.startingCash.asOf = plan.opening.asOf;
      for (const account of plan.startingCash.breakdown) {
        account.evidenceDate = plan.opening.asOf;
        if (account.id === 'chequing-a') account.value = 600;
      }
    };
    w.accounts.find(a => a.id === 'chequing-a').value = 2000 + posted;
    const credit = (id, amount) => H.lm({ id, date: '2026-10-18', amount: -amount,
      category: 111, account: 'chequing-a', payee: 'Invented side work', pending: id === 9091 });
    w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll',
      account: 'chequing-a', payee: 'Invented employer' })];
    if (pending) w.transactions.push(credit(9091, 50));
    if (posted) w.transactions.push({ ...credit(9092, posted), pending_transaction_id: 9091 });
    const { data, error } = H.dataOf(w);
    assert.ok(!error);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const v = page.context().recommendation.payPeriodViews.find(view => view.role === 'active');
    const summary = v.stackSummary;
    // 600 Bills + 500 Weekly, plus 1400 salary less 400 household.
    assert.deepEqual([v.opening, summary.income.other.amount, summary.income.total.amount,
      summary.surplus.amount, v.plannedPeriodClose], [1100, posted, 1400 + posted, 1000 + posted, 2100 + posted], label);
    const extras = v.income.filter(r => r.otherIncome);
    assert.equal(extras.filter(r => r.status === 'received').length, posted ? 1 : 0, label);
    if (pending && !posted) {
      assert.equal(extras.length, 1);
      assert.deepEqual([extras[0].status, extras[0].alreadyInCash, extras[0].actual,
        summary.income.other.items[0].counted], ['arriving', false, null, null]);
      assert.equal(extras[0].amount, 50, 'the original hint remains available');
      assert.doesNotMatch(page.sandbox.StackWaterfall.html(page.context(), { otherOpen: true }), />\$50</);
    }
    if (v.paydaySweep != null) assert.equal(v.paydaySweep, 1600 + posted, label);
    assert.equal(page.errors.length, 0);
  }
}

module.exports = { provePendingOtherIncome };
