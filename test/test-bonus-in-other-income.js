'use strict';
// The yearly payroll bonus stands in Other income, never in Dale's income (owner, 2027-01-01). Same total, same Surplus. Invented data only.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast.js');

const PAY = 1400, BONUS = 5000;
const views = (withBonus, id = 'payrollBonus', label = 'Payroll bonus — Seaspan') => {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -PAY, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  const { data, error } = H.dataOf(w); assert.ifError(error);
  const o = data.liveOverlay, plan = structuredClone(data.plan);
  if (withBonus) for (const year of [2026, 2027]) plan.income.push({ id: year === 2026 ? id : id + '-' + year, label, frequency: 'once', date: year + '-11-12', amount: BONUS, confidence: 'estimated' });
  return F.recommend(plan, w.asOf, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals, operatingPlan: o.operatingPlan, observedCash: o.observedCash }).payPeriodViews;
};
const before = new Map(views(false).map(v => [v.start, v]));
for (const id of ['payrollBonus', 'bonus-next']) {
  const held = views(true, id).filter(v => (v.income || []).some(row => /onus/.test(row.label || '') && row.amount === BONUS));
  assert.ok(held.length >= 1, id + ': a period holds the bonus');
  for (const view of held) {
    const now = view.stackSummary.income, was = before.get(view.start).stackSummary.income;
    assert.equal(now.dale.amount, was.dale.amount, id + ': Dale\'s income is his regular pay alone');
    assert.equal(now.other.amount, was.other.amount + BONUS, id + ': the bonus is in Other income');
    assert.equal(now.total.amount, was.total.amount + BONUS, id + ': the total holds it once');
    assert.equal(Math.round((now.dale.amount + now.amanda.amount + now.other.amount) * 100), Math.round(now.total.amount * 100), 'the lines add up');
    const item = now.other.items.find(row => row.counted === BONUS);
    assert.ok(item && /bonus/i.test(item.name), id + ': its row in the list has its name');
    assert.equal(now.other.trust, 'estimated', id + ': an estimate stays one');
  }
}
console.log('bonus in other income: PASS');
