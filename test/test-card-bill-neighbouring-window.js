'use strict';
// #2601. The card minimum belongs to Oct 9–22. A Hydro charge dated
// Oct 20 pays the bill of Oct 24, in the following period.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.REFRESH_HOUSEHOLD_START = '2026-09-25';
const { H, at, identity } = require('./lib/refresh-household/scenario');
const card = 'travelvisa', cash = 'chequing-a', hydro = 'Invented Hydro Co';
identity.rules = identity.rules.filter(rule => rule.eventId !== 'hydro');
identity.rules.push({ eventId: 'hydro', payeePattern: hydro, atlasAccountId: card, direction: 'debit',
  lunchMoneyRecurringIds: ['7733'], lunchMoneyItemNames: [hydro] });
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const { loadStackPage } = require('./lib/budget-page-harness');

const date = d => H.dstr(H.day('2026-10-01') + d - 1);
const periods = [{ start: date(9), end: date(22) }, { start: date(23), end: date(36) }];
const tx = (id, d, acct, amount, cat, payee, extra) => ({
  id, acct, date: date(d), cents: Math.round(amount * 100), cat, payee, from: at(date(d), 8), ...extra
});
function input(rows, d, hour) {
  const m = H.canonical(), p = m.plan;
  p.income = [{ ...p.income[0], amount: 1500 }];
  p.budget.categories = [{ ...p.budget.categories[0], plannedPayday: 200 }];
  p.bills = [{ id: 'hydro', label: hydro, payee: hydro, confidence: 'confirmed', payingAccount: card,
    amount: 100, day: 24, frequency: 'monthly', jointCash: false, householdObligation: true }];
  p.obligations = [{ id: card + '-min', label: H.CARDNAME[card] + ' minimum', debtId: card, effect: 'payment',
    frequency: 'monthly', day: 21, amount: 60, confidence: 'confirmed', payingAccount: cash }];
  p.cardPurchaseCoverage.payDownOnly = [];
  p.commitments.forEach(c => { c.sinkingFund = true; });
  const t = at(date(d), hour);
  return [m, H.iso(t), H.snapshot(rows, t - 600000)];
}

function saved(session, period) {
  const matches = session.rows.map(r => JSON.parse(r.record).content)
    .filter(c => c.kind === 'closing' && c.period.start === period.start);
  assert.equal(matches.length, 1);
  return matches[0].publication.closeStackSurplus.amount;
}
async function read() {
  const rows = [-5,9,23,37,51].map(d => tx(81000 + d, d, cash, -1500, 'Payroll', 'Invented Employer'));
  rows.push(tx(81100, 20, card, 100, 'Utilities', hydro, { raw: { recurring_id: 7733 }, notes: 'bill paid: ' + hydro }));
  rows.push(tx(81120, 21, cash, 60, 'Transfer', 'TV123 TFR-TO C/C', { notes: 'card payment: Travel Visa' }));
  rows.push(tx(81121, 21, card, -60, 'Transfer', 'PAYMENT - THANK YOU'));
  await driver.session().refresh(...input(rows,19,12), 'ok', false);
  const visit = driver.session(), timer = driver.session(), answers = [];
  for (const [i, period] of periods.entries()) {
    const d = i ? 36 : 22;
    const current = await visit.refresh(...input(rows, d, 12), 'ok', false);
    await timer.refresh(...input(rows, d, 12), 'ok', false);
    if (!i) assert.ok(current.data.liveOverlay.currentPeriodActuals.representedActuals.some(r =>
      r.id === 'hydro' && r.date === date(24) && r.postedOn === date(20) && r.transactionId));
    const page = await loadStackPage({ data: current.data, periods: { monthly: [] } });
    if (page.selectedKey() !== period.start) page.selectPeriod(period.start);
    const view = page.context().recommendation.payPeriodViews.find(v => v.start === period.start);
    await timer.timed(...input(rows, d+1, 1), period);
    await visit.refresh(...input(rows, d+1, 12), 'ok', true);
    answers.push([view.stackSummary.surplus.amount, saved(visit, period), saved(timer, period)]);
  }
  console.log(answers);
  // 1,500 less 200 groceries and 60 minimum. Then 1,500 less 200 and 100 Hydro.
  // Release unused groceries at each close. Both writers must agree.
  assert.deepEqual(answers, [[1240,1440,1440], [1200,1400,1400]]);
}
driver.ready.then(read).catch(e => { console.error(e); process.exitCode = 1; }).finally(() => driver.close());
