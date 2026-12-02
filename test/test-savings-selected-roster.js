'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.ATLAS_TEST_APP_ROOT || path.resolve(__dirname, '..');
const F = require(path.join(root, 'public/forecast'));
const make = require('./fixtures/savings-selected-roster-data');
function run(mode) {
  const x = make(mode), before = JSON.stringify(x);
  const advice = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
  assert.equal(JSON.stringify(x), before);
  return { x, advice };
}
function select(r, start) {
  const period = r.advice.payPeriodViews.find(p => p.start === start);
  return F.savingsFundingPublication(r.advice.savingsFunding,
    { asOf: r.x.asOf, advice: r.advice, periodId: period.id });
}
const rows = packet => packet?.plannedRequirements?.rows || [];
for (const mode of ['ready', 'card', 'missing', 'stale']) {
  test(mode + ': inclusive planned retirement and remaining installment amount', () => {
    const r = run(mode), first = select(r, '2026-10-16'), second = select(r, '2026-10-30');
    assert.deepEqual(rows(first).map(z => z.key), ['group:installments', 'commitment:later']);
    assert.deepEqual(Array.from(rows(first)[0].members), ['next@2026-10-30']);
    assert.equal(rows(first)[0].needed, 40); // 50 and 30 paid in the plan by Oct29; next40 remains.
    assert.deepEqual(rows(second).map(z => z.key), ['commitment:later']);
    assert.equal(rows(second)[0].needed, 80);
    if (mode !== 'ready') {
      assert.equal(first.forecastClosing.status, 'unavailable');
      assert.equal(first.forecastClosing.stock, null);
      assert.equal(first.forecastClosing.trust, 'unknown');
      for (const row of rows(first)) { assert.equal(row.saved ?? null, null); assert.equal(row.thisPeriod ?? null, null); }
    }
    assert.equal(first.forecastClosing.actualSaved, null);
    assert.equal(first.forecastClosing.moneyMovementPermission, 'not-granted');
    assert.ok(first.plannedRequirements, 'Forecast publishes roster independently');
    for (const item of first.plannedRequirements.items) { assert.equal(item.saved, null); assert.equal(item.actualSaved, null); }
  });
  test(mode + ': navigation replay leaves selected and current publications unchanged', () => {
    const r = run(mode), current = r.advice.savingsFunding;
    const currentBefore = JSON.stringify(current);
    const first = select(r, '2026-10-16'), firstBefore = JSON.stringify(first);
    for (const item of first.plannedRequirements.items) {
      assert.doesNotMatch(item.label || '', /Invented early installment|Invented boundary installment/);
    }
    assert.ok(first.plannedRequirements.items.some(i => /Invented next installment/.test(i.label || '')));
    select(r, '2026-10-30');
    assert.equal(JSON.stringify(select(r, '2026-10-16')), firstBefore);
    assert.equal(JSON.stringify(current), currentBefore);
    assert.equal(current.plannedRequirements, undefined);
  });
}
test('unqualified all-retired roster stays empty rather than reconstructing current goals', () => {
  const r = run('card'), p = select(r, '2026-11-13');
  assert.deepEqual(rows(p), []);
  assert.equal(p.forecastClosing.status, 'unavailable');
});
test('unknown planning date retains its requirement without invented retirement or cents', () => {
  const r = run('undated'), p = select(r, '2026-10-30');
  assert.ok(rows(p).some(row => row.key === 'commitment:later'));
  assert.equal(p.forecastClosing.status, 'unavailable');
});
test('selected roster cannot be replayed under another period boundary', () => {
  const r = run('card'), period = r.advice.payPeriodViews.find(p => p.start === '2026-10-16');
  const p = r.advice.savingsFunding.periodViews.find(p => p.id === period.id).packet;
  if (p.plannedRequirements) p.plannedRequirements.end = '2026-11-12';
  assert.equal(F.savingsFundingPublication(r.advice.savingsFunding,
    { asOf: r.x.asOf, advice: r.advice, periodId: period.id }), null);
});
test('partially retired installment group keeps two later members and no withheld contributions', () => {
  const x = make('card');
  x.plan.commitments.push({ id: 'last', label: 'Invented fourth installment', group: 'installments',
    date: '2026-11-04', amount: 60, confidence: 'confirmed', sinkingFund: true });
  const advice = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
  const p = select({ x, advice }, '2026-10-16'), row = rows(p)[0];
  assert.equal(row.needed, 100); // only next40 + last60, not early50 + boundary30.
  assert.deepEqual(Array.from(row.members), ['next@2026-10-30', 'last@2026-11-04']);
  const members = p.plannedRequirements.items.filter(item => row.members.includes(item.key));
  assert.equal(members.length, 2);
  assert.ok(members.every(m => m.saved === null && m.actualSaved === null));
  assert.equal(p.forecastClosing.stock, null);
});
for (const damage of ['missing', 'row-money', 'item-money']) test('malformed planned roster ' + damage + ' fails closed', () => {
  const r = run('card'), period = r.advice.payPeriodViews.find(p => p.start === '2026-10-16');
  const p = r.advice.savingsFunding.periodViews.find(p => p.id === period.id).packet;
  if (damage === 'missing') delete p.plannedRequirements;
  if (damage === 'row-money') p.plannedRequirements.rows[0].forecastSaved = 1;
  if (damage === 'item-money') p.plannedRequirements.items[0].forecastContribution = 1;
  assert.equal(F.savingsFundingPublication(r.advice.savingsFunding,
    { asOf: r.x.asOf, advice: r.advice, periodId: period.id }), null);
});
test('overdue unproved cost stays visible without claiming actual settlement', () => {
  const x = make('card'); x.plan.commitments[0].date = '2026-10-06';
  const advice = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
  const p = select({ x, advice }, '2026-10-30');
  // PA-3 flip (Muse ruling): the elapsed cost retires from later projected
  // periods and stays visible, unpaid, in the current goal rows instead.
  assert.ok(!p.plannedRequirements.items.some(i => i.id === 'early'));
  assert.ok(advice.savingsFunding.rows.some(row => row.members.includes('early@2026-10-06')));
  assert.equal(p.forecastClosing.status, 'unavailable');
});
