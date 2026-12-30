'use strict';
// A pay period that has ended owns no cash of today, no funding, sweep or permission, also while the page still stands on the reading made
// before the payday (Manual section 2, Amendment 3.3 item 4). Its Surplus, income, bills and spending stay as that reading showed them.
// Without any picture every field of a period is still there, without a figure.
// Invented household: payday Aug 28. By hand, Aug 14 to 27: pay 2,600 - bill 70 - 1,844.49 spent = 685.51.
// `node test/test-ended-period-owns-no-cash.js`
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const Case = require('./ledger-simulator/payday-previous-day-budget');
const { loadStackPage } = require('./lib/budget-page-harness');
const { whole } = require('./lib/whole-dollars');
const Fixture = require('./fixtures/budget-surface-data');
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');

const real = fs.readFileSync;
fs.readFileSync = (file, ...rest) => (typeof file === 'string' && path.resolve(file) === Case.IDENTITY ? JSON.stringify(Case.IDENTITY_RULES) : real.call(fs, file, ...rest));
const ENDED = '2026-08-14', RUNNING = '2026-08-28';
// Every name here is absent or null on an ended period; the running one is checked to have some of them, so the list means something.
const OF_TODAY = ['fromTodayFunding', 'paydaySchedule', 'paydaySweep', 'opening', 'openingAsOf', 'openingSource', 'currentBalance', 'liveCurrentBalance',
  'incomeAdded', 'plannedPeriodClose', 'plannedPeriodCloseTerms', 'cardPurchaseCoverage', 'cardReserveShortfall', 'operatingCashExplanation',
  'paydayBoundaryBillsObservation', 'postedBillsAccountMovements', 'billsAccountPeriodBalance', 'spendingCycleLabel'];
const STACKS_OF_TODAY = ['cashAssessment', 'savings', 'savingsAtBalance', 'billsAccount'];
const held = view => [...OF_TODAY.filter(key => view[key] != null), ...STACKS_OF_TODAY.filter(key => view.stackSummary[key] != null).map(key => 'stackSummary.' + key),
  ...(view.openingKnown ? ['openingKnown'] : []), ...([...view.householdBudget, ...(view.stackSummary.budgetRows || [])].some(row => row.remaining != null || row.overspend != null) ? ['householdBudget.remaining'] : [])];
const figures = view => [view.stackSummary.surplus.amount, view.incomeTotal, view.periodBillLoad, view.householdBudget.reduce((sum, row) => sum + Math.round((row.spent || 0) * 100), 0) / 100];
const HAND = [685.51, 2600, 70, 1844.49];
// The Surplus and the lines it is printed under come from one view, so they add up to the cent, and so do the bills under the Bills line.
function addsUp(view) {
  const { income, bills, creditBreakdown, surplus } = view.stackSummary, cents = value => Math.round((value || 0) * 100);
  assert.equal(cents(surplus.amount), cents(income.total.amount) - cents(bills.other) - cents(bills.mortgage) - cents(surplus.terms.household)
    - cents(surplus.terms.credit) - cents(surplus.terms.savingsItemSpending), 'the lines add up to the Surplus');
  assert.deepEqual([cents(income.total.amount), cents(bills.other), cents(creditBreakdown.total)], [surplus.terms.income, surplus.terms.bills, surplus.terms.credit].map(cents));
  assert.equal(view.bills.reduce((sum, row) => sum + cents(row.amount), 0), cents(bills.other), 'the bills under the line');
}
// The same on the page itself: the printed lines give the printed Surplus, in the box and on the button. They are whole dollars (Dale,
// 2026-12-29), so together they can miss it by one for each line; to the cent they are checked above (addsUp).
function printed(page) {
  page.selectPeriod(ENDED);
  const html = page.blockHtml('waterfall'), number = text => Math.round(Number(text.replace('\u2212', '-').replace(/[+$,]/g, '')) * 100);
  const at = Object.fromEntries([...html.matchAll(/data-source="([^"]+)">([^<]+)</g)].map(match => [match[1].split('.').slice(1).join('.') || match[1], number(match[2])]));
  const button = new RegExp('data-stack-period="' + ENDED + '"[\\s\\S]*?data-stack-chip-amount[^>]*>([^<]*)<').exec(page.blockHtml('timeline'))[1];
  const total = at['income.total.amount'], pays = ['dale', 'amanda', 'other'].reduce((sum, who) => sum + (at['income.' + who + '.amount'] || 0), 0);
  assert.ok(Math.abs(pays - total) <= 100, 'the pays give the total');
  const lines = total - at['bills.other'] - at['surplus.terms.household'] - (at['bills.mortgage'] || 0) - (at['surplus.terms.credit'] || 0);
  assert.ok(Math.abs(at['surplus.amount'] - lines) <= 200, 'the printed lines give the printed Surplus');
  assert.equal(number(button), at['surplus.amount'], 'the button');
  return [total, at['bills.other'], at['surplus.terms.household'], at['surplus.amount']].map(cents => cents / 100);
}
const open = async data => {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return { page, views: page.context().recommendation.payPeriodViews, view: start => page.context().recommendation.payPeriodViews.find(row => row.start === start) };
};
// The reading of one evening, opened later while every newer one is refused.
const later = async (evidenceDay, openedAt) => {
  const { data } = await Case.serve(Case.bankReading({ evidenceDay, requestDay: evidenceDay }));
  return Live.withLatestCompleteRefresh({ data, checkedAt: evidenceDay + 'T18:00:00.000Z' }, { qualified: false, reason: 'provider-unavailable', attemptedAt: openedAt, checkedAt: openedAt });
};

const CASES = {
  async 'while it runs it owns them'() {
    const { data } = await Case.serve(Case.bankReading({ requestDay: Case.YESTERDAY })), view = (await open(data)).view(ENDED);
    assert.equal(view.role, 'active');
    assert.deepEqual(figures(view), HAND);
    for (const key of ['fromTodayFunding', 'paydaySchedule', 'currentBalance', 'billsAccountPeriodBalance', 'stackSummary.cashAssessment', 'stackSummary.billsAccount'])
      assert.ok(held(view).includes(key), key);
  },
  async 'on the payday, and three days after it'() {
    const payday = (await Case.serve(Case.bankReading())).data;
    for (const data of [payday, await later('2026-08-27', '2026-08-28T18:00:00.000Z'), await later('2026-08-27', '2026-08-31T18:00:00.000Z')]) {
      const { page, view } = await open(data);
      assert.equal(page.selectedKey(), RUNNING);
      assert.deepEqual([held(view(ENDED)), figures(view(ENDED))], [[], HAND]);
      addsUp(view(ENDED));
      assert.deepEqual(printed(page), [2600, 70, 1844.49, 685.51].map(whole));
      assert.deepEqual([view(ENDED).unconfirmedBills, view(ENDED).remainingBills], [70, 0], 'the bill nobody has seen paid');
    }
  },
  // The second pay, 1,450, was due on the last day and is not in the reading: no finished figure. By hand 2,600 + 1,450 - 70 - 1,844.49 = 2,135.51.
  async 'a second pay that has not come yet'() {
    for (const [day, ran] of [[Case.YESTERDAY, true], [Case.PAYDAY, false]]) {
      const plan = Case.inventedPlan(), payload = Case.bankReading({ requestDay: day });
      plan.plan.income.push({ id: 'partner', label: 'Invented second pay', frequency: 'monthly', day: 27, amount: 1450, confidence: 'estimated' });
      const env = { ATLAS_LIVE_OVERLAY: 'live', ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt, LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY', ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2',
        ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live' }) };
      const { page, view } = await open(await Live.applyForServer(plan, env, { evidence: { schema: Memory.SCHEMA, payload: Memory.sourceInputs(payload) } }));
      assert.equal(view(ENDED).role === 'active', ran);
      assert.deepEqual(printed(page), [4050, 70, 1844.49, 2135.51].map(whole), day);
      if (!ran) assert.deepEqual(held(view(ENDED)), []);
      addsUp(view(ENDED));
    }
  },
  async 'a reading older than the last day of the period'() {
    const { page, view } = await open(await later('2026-08-26', '2026-08-28T18:00:00.000Z'));
    assert.equal(page.selectedKey(), RUNNING);
    assert.deepEqual([held(view(ENDED)), figures(view(ENDED))], [[], HAND]);
    addsUp(view(ENDED));
  },
  async 'no picture at all: every field is there, none has a figure'() {
    const cold = Live.withoutCompleteRefresh({ ...require('./ledger-simulator/household').world(73, 5, []).data, liveOverlay: { applied: false, reason: 'missing-live-cash-evidence' } });
    const { page, views } = await open(cold), F = page.context().Forecast;
    const own = F.recommend(cold.plan, cold.meta.asOf, F.budgetRecommendInputs(cold, { periods: null, settlementEvidence: null })).payPeriodViews;
    // The periods this page withholds: Forecast's plan alone gave them a Surplus.
    const withheld = own.filter(row => row.stackSummary.surplus.amount !== null).map(row => row.start);
    assert.ok(views.length > 3 && withheld.length > 1);
    for (const view of views) {
      const before = own.find(row => row.start === view.start);
      assert.deepEqual(Object.keys(before).filter(key => view[key] === undefined && before[key] !== undefined), [], view.start + ': fields gone');
      assert.equal(view.stackSummary.surplus.amount, null);
      if (withheld.includes(view.start)) for (const key of ['opening', 'currentBalance', 'liveCurrentBalance', 'balanceAfterDeductions', 'predictedEndingBalance']) assert.ok(typeof view[key] !== 'number', view.start + ' ' + key);
    }
  },
};
(async () => {
  let bad = 0;
  for (const [name, test] of Object.entries(CASES)) {
    if (process.argv[2] && process.argv[2] !== name) continue;
    try { await test(); console.log('PASS ' + name); } catch (error) { bad++; console.log('FAIL ' + name + ': ' + error.message.split('\n').slice(0, 14).join(' / ')); }
  }
  process.exit(bad ? 1 : 0);
})();
