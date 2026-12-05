'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const { capturePages } = require('../../scripts/figures-page-capture');
const H = require('../acceptance/harness');

function proveFixedBillDistinctCycles() {
  const scenarios = [
    { label: 'one completed cycle', dates: ['2026-09-11', '2026-09-12', '2026-09-13'], fixed: false },
    { label: 'two completed cycles', dates: ['2026-08-12', '2026-09-12'], fixed: false },
    { label: 'three completed cycles', dates: ['2026-07-12', '2026-08-12', '2026-09-12'], fixed: false },
  ];
  for (const { label, dates, fixed } of scenarios) {
    H.resetCaptures();
    const w = H.baseWorld('2026-10-14');
    const bill = { id: 'utility', label: 'Invented utility', payee: 'Invented utility', amount: 90,
      frequency: 'monthly', day: 12, confidence: 'confirmed' };
    const payment = (date, amount) => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee: bill.payee });
    w.bills = [bill];
    w.transactions = [payment('2026-10-12', 60)];
    w.amountHistory = { transactions: [...dates.map(date => payment(date, 90)), ...w.transactions] };

    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    assert.equal(data.liveOverlay.applied, true);
    const rec = Forecast.recommend(data.plan, w.asOf, Forecast.budgetRecommendInputs(data, { periods: [] }));
    const period = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && w.asOf <= p.end);
    const row = period.bills.find(b => b.id === bill.id);
    // Rule 17 (#1832): matching history never makes a bill fixed. The variable bill settles at 60 in every
    // case: three independent cycles no longer establish a price of 90, so nothing stays due.
    assert.deepEqual([row.status, row.actual, row.remaining], fixed ? ['still due', 60, 30] : ['PAID', 60, 0], label);
    assert.equal(data.plan.bills.find(b => b.id === bill.id).amountFixed, fixed ? true : undefined, label);
    if (!fixed) {
      const root = path.resolve(__dirname, '../..');
      const page = capturePages(data, [], root, { recordHtml: true });
      assert.deepEqual(page.runs[0].loadErrors, []);
      const current = page.stack.states.find(s => s.id === 'stack:' + period.start);
      const sheet = current.html.sheets['bill:utility@2026-10-12'];
      assert.match(sheet, /stack-sheet-big[^>]*>\$60<\/div>/, 'the current bill sheet shows the posted amount');
    }
  }
}

module.exports = { proveFixedBillDistinctCycles };

if (require.main === module) proveFixedBillDistinctCycles();
