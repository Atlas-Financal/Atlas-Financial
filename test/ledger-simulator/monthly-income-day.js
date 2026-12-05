'use strict';
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

const side = { id: 'monthly-side', label: 'Invented monthly receipt', frequency: 'monthly',
  firstDue: '2026-10-05', amount: 500, confidence: 'confirmed' };
const start = '2026-10-23', end = '2026-11-05';
function world(stream) {
  const w = H.baseWorld('2026-10-27');
  w.income.push(stream);
  w.bills = [{ id: 'studio', label: 'Invented studio', frequency: 'monthly', day: 28, amount: 40,
    payingAccount: 'chequing-a', confidence: 'confirmed', dateConfidence: 'confirmed' }];
  w.transactions = [H.lm({ id: 8401, date: start, amount: -1400, account: 'chequing-a', payee: 'Invented employer' })];
  return w;
}
function observe(stream, overrides = {}) {
  H.resetCaptures();
  const { error, data } = H.dataOf(world(stream));
  assert.ifError(error);
  assert.equal(data.liveOverlay.applied, true);
  const opts = { ...F.budgetRecommendInputs(data, { periods: [] }), ...overrides };
  const views = F.recommend(data.plan, data.meta.asOf, opts).payPeriodViews;
  return { data, views, current: views.find(v => v.timelineRole === 'current') };
}
async function proveMonthlyIncomeDay() {
  const good = observe({ ...side, day: 31 });
  assert.equal(good.current.incomeTotal, 1900);
  assert.deepEqual(F.occurrences({ ...side, day: '31' }, '2026-11-01', '2026-11-30'), ['2026-11-30']);
  for (const day of [undefined, null, '', 0, -1, 1.5, 32, 'not a day', true, [31]]) {
    const invalid = { ...side, day };
    assert.deepEqual(F.occurrences(invalid, start, end), [], 'no invented occurrence for ' + JSON.stringify(day));
    const result = observe(invalid);
    assert.equal(result.current.incomeTotal, null);
    assert.equal(result.current.incomeTrust, 'unavailable');
    assert.match(result.current.incomeUnavailableReason, /this month, date to confirm/i);
    assert.deepEqual(result.current.income, good.current.income.filter(row => row.id !== side.id));
    assert.deepEqual(result.current.bills, good.current.bills);
    assert.equal(result.current.periodBillLoad, 40);
    assert.equal(result.views.length, good.views.length);
  }
  const { data } = observe(side);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current').incomeTotal, null);
  assert.match(page.blockHtml('waterfall'), /data-source="stackSummary\.income\.total\.amount"[^>]*data-unpublished="true"/);
  assert.match(page.blockHtml('waterfall'), /data-source="stackSummary\.bills\.other"[^>]*>[^<]*\$40/);
  assert.deepEqual(page.errors, []);
  assert.equal(observe(side, { disabled: [side.id] }).current.incomeTotal, 1400);
  assert.equal(observe({ ...side, firstDue: '2026-11-06' }).current.incomeTotal, 1400);
  assert.equal(observe({ ...side, lastDue: '2026-10-22' }).current.incomeTotal, 1400);
  assert.equal(observe({ ...side, timingBefore: { frequency: 'monthly', day: 31, from: '2026-11-06' } }).current.incomeTotal, 1900);
  assert.equal(observe({ ...side, day: 31, timingBefore: { frequency: 'monthly', from: '2026-11-06' } }).current.incomeTotal, null);
}
module.exports = { proveMonthlyIncomeDay };
if (require.main === module) proveMonthlyIncomeDay().then(() => console.log('PASS monthly income schedule'))
  .catch(error => { console.error(error); process.exitCode = 1; });
