'use strict';

// #2602. A late payroll debit reduces the finished figure exactly once.
// The saved period and the next payday stay unchanged.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.REFRESH_HOUSEHOLD_START = '2026-09-25';
const { H, at, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
driver.setMap(H.accountMap);

const date = d => H.dstr(H.day('2026-10-01') + d - 1);
const tx = (acct, d, amount, cat, payee) => ({ acct, date: date(d), cents: Math.round(amount * 100), cat, payee, from: at(date(d), 8) });
const period = { start: date(9), end: date(22) };
const captured = session => session.rows.map(r => JSON.parse(r.record).content)
  .filter(c => c.kind === 'closing' && c.period.start === period.start)
  .map(c => c.publication.closeStackSurplus?.amount);
async function journal(kind) {
  const visit = driver.session(), timer = driver.session();
  const rows = [-5, 9, 23, 37, 51].map(d => tx('chequing-a', d, -1000, 'Payroll', 'Invented Employer'));
  rows.push(tx('chequing-b', 10, 400, 'Groceries', 'Invented Grocer'));
  if (kind !== 'none') rows.push({ ...tx('chequing-a', 21, 200, 'Payroll', 'Invented Employer recovery'),
    pending: kind === 'pending', from: at(date(28), 8) });
  const lines = rows.map((r, i) => ({ id: 73000 + i, ...r }));
  function input(d, hour = 12) {
    const m = H.canonical(), p = m.plan;
    p.income = [{ ...p.income[0], amount: 1000 }];
    p.obligations = [];
    p.bills = [];
    p.budget.categories = [{ ...p.budget.categories[0], plannedPayday: 400 }];
    p.commitments.forEach(r => { r.sinkingFund = true; });
    return [m, H.iso(at(date(d), hour)), H.snapshot(lines, at(date(d), hour) - 600000)];
  }
  await visit.refresh(...input(22), 'ok', false);
  await timer.refresh(...input(22), 'ok', false);
  for (const day of [23, 24, 26]) {
    const code = await timer.timed(...input(day, 1), period);
    const r = await visit.refresh(...input(day), 'ok', true);
    console.log(kind, day, code, r.cap.map(c => c.closing), captured(visit), captured(timer));
    if (captured(visit).length && captured(timer).length) break;
  }
  const sessions = [visit, timer];
  const records = sessions.map(s => s.rows.map(r => r.record));
  const seen = [];
  for (const d of [28, 29, 31]) {
    if (d === 31) visit.restart();
    const r = await visit.refresh(...input(d), 'ok', true);
    const recheck = await timer.timed(...input(d, 16), period);
    const page = await loadStackPage({ data: r.data, periods: { monthly: [] } });
    if (page.selectedKey() !== period.start) page.selectPeriod(period.start);
    const v = page.context().recommendation.payPeriodViews.find(o => o.start === period.start);
    const figure = v.stackSummary.surplus.amount;
    console.log(kind, d, r.data.meta.asOf, figure, stripMarkup(page.blockHtml('waterfall')).match(/Surplus after deductions .{0,13}/)?.[0]);
    seen.push(figure);
    console.log('timer', recheck);
    sessions.forEach((s, i) => {
      assert.deepEqual(captured(s), [600]);
      assert.ok(records[i].every((record, j) => s.rows[j]?.record === record));
    });
  }
  return seen;
}
(async () => {
  await driver.ready;
  const results = [];
  for (const kind of ['none', 'posted', 'pending']) results.push(await journal(kind));
  // 1,000 - 400 = 600, less one employer debit of 200 gives 400.
  assert.deepEqual(results, [[600, 600, 600], [400, 400, 400], [400, 400, 400]]);
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => driver.close());
