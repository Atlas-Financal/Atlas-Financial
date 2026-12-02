'use strict';
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const F = require('../../public/forecast');
function world(anchor) {
  const w = H.baseWorld('2026-10-27');
  w.income.push({ id: 'side', label: 'Invented side income', frequency: 'biweekly', anchor, amount: 300, confidence: 'confirmed' });
  w.bills = [{ id: 'studio', label: 'Invented studio', frequency: 'monthly', day: 28, amount: 40,
    payingAccount: 'chequing-a', confidence: 'confirmed', dateConfidence: 'confirmed' }];
  w.transactions = [H.lm({ id: 8401, date: '2026-10-23', amount: -1400, account: 'chequing-a', payee: 'Invented employer' })];
  return w;
}
function observe(anchor) {
  H.resetCaptures();
  const { error, data } = H.dataOf(world(anchor));
  assert.ifError(error);
  assert.equal(data.liveOverlay.applied, true);
  const views = F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, { periods: [] })).payPeriodViews;
  return { data, views, current: views.find(v => v.timelineRole === 'current') };
}
function proveBiweeklyIncomeAnchor() {
  const good = observe('2026-10-23');
  assert.equal(good.current.income.find(row => row.id === 'payroll').settlement, 'represented');
  assert.equal(good.current.income.find(row => row.id === 'side').actual, null);
  for (const anchor of [undefined, '', 'bad', '2026-02-30', null]) {
    const result = observe(anchor);
    assert.equal(result.views.length, good.views.length);
    assert.equal(result.current.incomeTotal, null);
    assert.match(result.current.incomeUnavailableReason, /anchor date/);
    assert.deepEqual(result.current.income, good.current.income.filter(row => row.id !== 'side'));
    assert.deepEqual(result.current.bills, good.current.bills);
    assert.equal(result.current.periodBillLoad, 40);
    assert.deepEqual(result.data.plan.opening.representedEvents, good.data.plan.opening.representedEvents);
  }
}
async function proveStack() {
  for (const anchor of ['2026-10-23', undefined, '', 'bad', '2026-02-30', null]) {
    const { data } = observe(anchor);
    const h = await H.openBudget(data, { view: 'stack' });
    try {
      const waterfall = h.page.locator('#stack-root [data-stack-block="waterfall"]');
      const cell = source => waterfall.locator('[data-source="' + source + '"]').first();
      assert.equal(new URL(h.page.url()).pathname, '/');
      assert.ok((await h.periods()).length > 1);
      const total = cell('stackSummary.income.total.amount');
      if (anchor === '2026-10-23') assert.equal(await total.innerText(), '$1,700');
      else assert.equal(await total.getAttribute('data-unpublished'), 'true');
      assert.equal(await cell('stackSummary.bills.other').innerText(), '$40');
      assert.equal(await cell('budgetHold').innerText(), '$400');
      assert.deepEqual(h.errors, []);
    } finally { await h.close(); }
  }
}

module.exports = { proveBiweeklyIncomeAnchor };
if (require.main === module) proveStack().catch(error => { console.error(error); process.exitCode = 1; }).finally(H.closeBrowser);
