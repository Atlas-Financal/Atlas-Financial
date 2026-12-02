'use strict';
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');

const start = '2026-10-23', end = '2026-11-05';
const bill = { id: 'studio', label: 'Invented studio', amount: 300, frequency: 'monthly', day: 28,
  payingAccount: 'chequing-a', confidence: 'confirmed', dateConfidence: 'confirmed' };
const prior = { frequency: 'biweekly', from: '2026-11-06' };
const validPrior = { ...bill, timingBefore: { ...prior, anchor: start } };
const unknownPrior = { ...bill, timingBefore: prior };
const unknownCurrent = { ...bill, frequency: 'biweekly', timingBefore: { from: '2026-11-06', frequency: 'monthly', day: 28 } };
const controls = [
  [unknownPrior, null], [validPrior, 300], [bill, 300],
  [{ ...unknownPrior, timingBefore: { ...prior, anchor: '2026-02-30' } }, null],
  [{ ...unknownPrior, timingBefore: { ...prior, from: start } }, 300],
  [{ ...unknownPrior, firstDue: '2026-11-06' }, 0],
  [{ ...unknownPrior, lastDue: '2026-10-22' }, 0],
  [{ ...unknownPrior, householdObligation: false }, 0],
  [{ ...unknownCurrent, needsDate: true }, null],
  [{ ...unknownCurrent, firstDue: '2026-02-30' }, null],
  [unknownCurrent, 300], [{ ...unknownCurrent, timingBefore: { ...unknownCurrent.timingBefore, from: start } }, null],
];

function observed(row) {
  H.resetCaptures();
  const w = H.baseWorld('2026-10-27');
  w.bills = [row];
  w.transactions = [H.lm({ id: 8401, date: start, amount: -1400, account: 'chequing-a', payee: 'Invented employer' })];
  const { error, data } = H.dataOf(w);
  assert.ifError(error);
  assert.equal(data.liveOverlay.applied, true);
  const opts = F.budgetRecommendInputs(data, { periods: [] });
  const views = F.recommend(data.plan, w.asOf, opts).payPeriodViews;
  return { data, opts, views, current: views.find(v => v.timelineRole === 'current') };
}

function proveBiweeklyBillAnchor() {
  for (const [row, amount] of controls) {
    const { data, opts, current } = observed(row);
    const state = F.scheduledAmountState(data.plan, start, end, opts);
    assert.equal(state.status, amount === null ? 'unavailable' : 'ready');
    assert.equal(state.unknowns.some(u => u.id === bill.id && u.reason === 'bill-date-unknown' && u.date === null), amount === null);
    assert.equal(current.periodBillLoad, amount);
    assert.equal(current.stackSummary.surplus.amount, amount === null ? null : 1000 - amount);
    assert.equal(current.income.find(r => r.id === 'payroll').settlement, 'represented');
  }
  // Whole-bill input errors carry no synthetic cutover bounds, even when the other term is valid.
  for (const override of [{ needsDate: true }, { firstDue: '2026-02-30' }, { firstDue: 0 }]) {
    const { data, opts } = observed({ ...unknownCurrent, ...override });
    const state = F.scheduledAmountState(data.plan, prior.from, '2026-11-19', opts);
    const unknown = state.unknowns.find(u => u.id === bill.id && u.reason === 'bill-date-unknown');
    assert.ok(unknown);
    assert.equal(unknown.from, null);
    assert.equal(unknown.through, undefined);
  }
  const { data, opts, views } = observed(unknownPrior);
  const later = views.find(v => v.start === prior.from);
  assert.equal(later.periodBillLoad, 0);
  assert.equal(views.find(v => v.start === '2026-11-20').periodBillLoad, 300);
  const transition = observed({ ...unknownPrior, timingBefore: { ...prior, from: '2026-10-28' } }).current;
  assert.equal(transition.periodBillLoad, null);
  assert.deepEqual(transition.bills.filter(b => b.id === bill.id).map(b => b.date), ['2026-10-28']);
  assert.equal(F.scheduledAmountState(data.plan, start, end, { ...opts, disabled: [bill.id] }).status, 'ready');
}

async function proveStack() {
  for (const [row, amount] of controls) {
    const { data } = observed(row);
    const h = await H.openBudget(data, { view: 'stack' });
    try {
      assert.equal(new URL(h.page.url()).pathname, '/');
      const waterfall = h.page.locator('#stack-root [data-stack-block="waterfall"]');
      const cell = source => waterfall.locator('[data-source="' + source + '"]').first();
      const bills = cell('stackSummary.bills.other'), surplus = cell('stackSummary.surplus.amount');
      if (amount === null) {
        assert.equal(await bills.getAttribute('data-unpublished'), 'true');
        assert.equal(await surplus.getAttribute('data-unpublished'), 'true');
      } else {
        assert.equal(await bills.innerText(), '$' + amount);
        assert.equal(await surplus.innerText(), amount === 0 ? '+$1,000' : '+$700');
      }
      assert.equal(await cell('stackSummary.income.total.amount').innerText(), '$1,400');
      assert.equal(await cell('budgetHold').innerText(), '$400');
      assert.deepEqual(h.errors, []);
    } finally { await h.close(); }
  }
}
module.exports = { proveBiweeklyBillAnchor };
if (require.main === module) proveStack().catch(e => { console.error(e); process.exitCode = 1; }).finally(H.closeBrowser);
