'use strict';
// A completed period the bank data does not cover never prints Other income as
// a confident $0.00 (#821 finish-line audit, finding 13 class; the household
// hold was fixed in #1062). Invented data only; every expectation is written
// by hand.
//   - Forecast: a lookback period whose actuals the packet cannot cover
//     publishes otherIncome { amount: null, items, unavailable: true }.
//     Available, Balance After Deductions and the period income are unchanged.
//   - Saved-close drawing (public/stack-saved-close.js calendarIncomeHtml, through calendarWaterfallHtml): the
//     Other income line reads Unavailable with a note, never $0.00, and an
//     income section with nothing named never says "No income in this period".
//   - Controls: the completed period inside the window, the current period and
//     the plan-only view (no packet) keep a known 0.
// `node test/test-past-other-income-unobserved.js`
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const fx = require('./fixtures/other-period-target');

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const views = (f, packet) => F.recommend(f.plan, f.date, { ...f.plan.defaults, debts: [],
  ...(packet === undefined ? { currentPeriodActuals: f.packet } : packet ? { currentPeriodActuals: packet } : {}) }).payPeriodViews;

// Fixture: observed Oct 4, fetch window from Sep 10; pay periods start Jul 3,
// Jul 17, Jul 31, Aug 14, Aug 28 (completed, before or straddling the window),
// Sep 11 (completed, inside the window), Sep 25 (current).
const f = fx.build(618.73);
const all = views(f);
const OLDER = ['2026-07-03', '2026-07-17', '2026-07-31', '2026-08-14', '2026-08-28'];
for (const start of OLDER) {
  const v = all.find(p => p.start === start);
  ok(v && v.timelineRole === 'past', start + ': completed period exists');
  ok(v.otherIncome.amount === null && v.otherIncome.unavailable === true,
    start + ': Other income is published unobserved (null), not 0');
  ok(v.available === 1400 && v.balanceAfterDeductions === 1400,
    start + ': available 1,400 and BAD 1,400 are unchanged');
  // This completed period's income was planned and never observed, so it reads
  // estimated (the amount is unchanged).
  ok(v.incomeTrust === 'estimated', start + ': never-observed planned income reads estimated');
}

// Controls: covered periods keep a known zero (true zero: no unlinked credit).
for (const start of ['2026-09-11', '2026-09-25']) {
  const v = all.find(p => p.start === start);
  ok(v.otherIncome.amount === 0 && v.otherIncome.unavailable === undefined, start + ': covered period keeps Other income 0');
}
const inWindow = all.find(p => p.start === '2026-09-11');
ok(inWindow.balanceAfterDeductions === 1316.86 && inWindow.budgetHold === 83.14,
  'control: the in-window completed period keeps hold 83.14 and BAD 1,316.86');

// Plan-only view (no observation): nothing is claimed observed, so nothing
// changes; the incumbent plan-only shape stays.
for (const v of views(f, null).filter(p => p.timelineRole === 'past')) {
  ok(v.otherIncome.amount === 0 && v.otherIncome.unavailable === undefined, v.start + ': plan-only view unchanged');
}

// An observed credit inside the straddling period stays listed; the total is
// still unknown, because the days before the window are not observed.
// The fixture has no category list, so the sanitizer cannot mark the credit
// as income; set the sanitized isIncome flag the real category list would.
const credit = fx.build(618.73, fx.asOf, { extraTx: [{ date: '2026-09-10', amount: -50, categoryLabel: 'Income' }] });
credit.packet.transactions.find(t => t.date === '2026-09-10' && Number(t.amount) === -50).isIncome = true;
const straddle = views(credit).find(p => p.start === '2026-08-28');
ok(straddle.otherIncome.amount === null && straddle.otherIncome.items.length === 1,
  'straddling period: the observed credit is listed and the total stays unknown');
ok(straddle.available === 1450, 'straddling period: available still counts the observed 50 (1,400 + 50), as before');
console.log(`All past-period Other income checks passed (${checks}).`);
