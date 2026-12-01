'use strict';

const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const { walk } = require('../lib/served-visibility');
const H = require('../acceptance/harness');
const { loadBudgetPage } = require('../lib/budget-page-harness');

function refundWorld(state) {
  const w = H.baseWorld();
  const reserve = w.accounts.find(a => a.id === 'savings');
  reserve.value = 1000;
  reserve.balanceDate = '2026-10-10';
  w.savingsPool = {};
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: false },
    { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true },
  ];
  w.links = [{ categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  const linked = { category: 'Trip', account: 'savings', payee: 'Invented store' };
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a' }),
    H.lm({ ...linked, date: '2026-10-12', amount: 500 }),
  ];
  if (state !== 'absent') {
    const refund = H.lm({ ...linked, date: '2026-10-13', amount: -200, pending: state === 'pending' });
    if (state === 'unknown') delete refund.is_pending;
    w.transactions.push(refund);
  }
  return w;
}

function proveSavingsRefundPosting() {
  // A dated 1,000 less a later 500 purchase leaves 500. After the 200 refund
  // settles, 700 is available, limited to the separate goal's 600 target.
  for (const [state, saved] of [['absent', '500.00'], ['pending', '500.00'], ['posted', '600.00']]) {
    const { data, error } = H.dataOf(refundWorld(state));
    assert.equal(error, null);
    const asOf = F.budgetAsOf(data);
    const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
    const page = loadBudgetPage();
    const ctx = { asOf, plan: data.plan, debts: data.debts, advice };
    const html = page.surfaceHtml(ctx);
    const row = html.match(/data-budget-savings-total-goal="commitment:gift">([\s\S]*?)<\/li>/);
    assert.ok(row, state + ': Classic Budget contains the separate goal');
    const value = row[1].match(/data-budget-savings-total-saved>([\s\S]*?)<\/span>/);
    assert.ok(value, state + ': Saved appears in the goal row');
    assert.equal(walk(value[1]).text, '$' + saved, state + ': Classic Budget Saved');
  }
}

module.exports = { refundWorld, proveSavingsRefundPosting };

if (require.main === module) proveSavingsRefundPosting();
