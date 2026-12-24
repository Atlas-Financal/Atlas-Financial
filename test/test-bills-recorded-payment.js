'use strict';
// Recorded household minimum action stays separate from issuer settlement, proved on Forecast's publication and the
// bill detail evidence. The old Budget page's Paid/qualifier markup checks retired with that page.
const { stripUnconfirmedBills } = require('./lib/unconfirmed-bills-addition');
const { stripMissingDeposit } = require('./lib/missing-deposit-addition');
const { stripPaydaySchedule: stripPayday } = require('./lib/payday-schedule-addition');
const { stripBankCheck } = require('./lib/bank-check-addition');
const stripPaydaySchedule = advice => stripBankCheck(stripPayday(advice).advice);
// Invented cents and explicit intent. Paid here records a complete household
// send; issuer satisfaction, cash inclusion and all financial totals stay separate.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const cp = require('node:child_process');
const F = require('../public/forecast');
const incumbentAdvice = require('./bills-period-end-legacy-comparison');
// Bills audit of 57cb421: the frozen side drops only lookback BAD figures.
const { recommendWithInventedCards } = require('./lib/invented-card-evidence');
const frozenBad = require('./bad-full-load-legacy').frozen;
const Detail = require('../public/bill-detail');
const source = require('./fixtures/card-backfill-data');
const NOW = '2026-10-05';
const BASE = 'ab4cd7ecbbdb776b21412f4cf255e8a8fb3c587c';
let checks = 0;
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
function fixture(records, includeClosed = false) {
  const x = source('triangle', 'triangle');
  x.data.meta.asOf = x.asOf = NOW;
  const p = x.data.plan;
  p.opening = { asOf: NOW, priorAsOf: '2026-08-19', representedEvents: [] };
  p.income[0].anchor = '2026-09-25';
  p.startingCash.breakdown[0].value = 785.17;
  p.budget.categories = [];
  p.obligations = [
    { id: 'triangle', label: 'Invented card minimum', debtId: 'triangle',
      effect: 'payment', frequency: 'monthly', day: 7, firstDue: '2026-10-07',
      amount: 43.21, confidence: 'estimated', payingAccount: 'chequing-a',
      statementOccurrences: [{ scheduledDate: '2026-10-07', dueDate: '2026-10-08',
        minimum: 47.39, currency: 'cad', confidence: 'confirmed' }],
      ...(records ? { sentPayments: records } : {}) },
    ...(includeClosed ? [{ id: 'mbna-aug31', label: 'Invented prior statement', debtId: 'mbna',
      effect: 'payment', frequency: 'once', date: '2026-08-31', amount: 31.17,
      confidence: 'confirmed', payingAccount: 'chequing-a' }] : []),
    { id: 'mbna', label: 'Invented recurring minimum', debtId: 'mbna',
      effect: 'payment', frequency: 'monthly', day: 31, firstDue: '2026-09-30',
      amount: 52.33, confidence: 'estimated', payingAccount: 'chequing-a' },
  ];
  return x;
}
function sent(changes = {}) {
  return { scheduledDate: '2026-10-07', confirmed: true, intent: 'minimum',
    debitId: 'invented-recorded-send', postedOn: NOW, amount: 52.67,
    currency: 'cad', fundingAccountId: 'chequing-a', pending: false, ...changes };
}
function publication(x, engine = F) {
  const r = engine.recommend(x.data.plan, NOW, { debts: x.data.debts });
  const period = r.payPeriodViews.find(p => p.timelineRole === 'current');
  return { r, period, row: period.bills.find(b => b.id === 'triangle') };
}
// The previous deployed engine is a regression reference for monetary fields,
// never the independent source of the new household-action expected value.
const prior = { module: { exports: {} }, console };
vm.runInNewContext(cp.execFileSync('git', ['show', BASE + ':public/forecast.js'], { encoding: 'utf8' }), prior);
const oldF = prior.module.exports;
// Since BASE, one intended money change: future card minimums carry the row's latest statement minimum (Dale, #821
// 7173859561; proved in test-future-minimums-carry-current). The frozen comparisons hold every other monetary field to
// BASE by switching only that carry off in the current engine.
const noCarryF = (() => {
  const { readForecastSource } = require('./lib/engine-source');
  const { runForecastSource } = require('./lib/engine-scripts');
  const src = readForecastSource(require.resolve('../public/forecast.js'));
  const anchor = '      if (prior && !statement) {\n';
  assert.equal(src.split(anchor).length, 2, 'carry anchor found exactly once');
  const context = { module: { exports: {} }, console };
  runForecastSource(src.replace(anchor, '      if (false) {\n'), context);
  return context.module.exports;
})();
function numbers(value, path = '', out = {}) {
  if (typeof value === 'number' || value === null) out[path] = value;
  else if (value && typeof value === 'object') Object.keys(value).forEach(k => numbers(value[k], path + '/' + k, out));
  return out;
}
// Fields main predates (categorySpendingTrends): proved empty, then removed.
const { withoutAuthorizedAdditions: withoutCategoryTrends } = require('./forecast-authorized-additions');
const cardsUnknown = value => value.cardPurchaseCoverage === undefined;
const incumbent = value => withoutCategoryTrends(stripMissingDeposit(stripPaydaySchedule(stripUnconfirmedBills(
  incumbentAdvice(value, NOW, { cardsUnknown: cardsUnknown(value) })).advice).advice).advice);
// A period that closed without its pay deposit has no income figure: the payday assumption covers planning only and never invents a
// deposit (ARCHITECTURE.md, owner policy 2026-09-11; Surplus low, never high, 3.3). No deposit exists here; the frozen engine kept 1,000.
// Only the paydays since the prior opening (2026-08-19) rest on that assumption; older ones stay as the frozen engine has them.
function setUnprovedPastPayAside(copy, frozen) {
  let withheld = 0;
  for (const name of ['pastPeriodViews', 'payPeriodViews']) copy[name].forEach((view, i) => {
    const old = frozen[name][i];
    if (!['2026-08-28', '2026-09-11'].includes(view.start)) return;
    eq([old.incomeTotal, view.timelineRole, view.incomeTotal, view.available, view.predictedEndingBalanceTerms, view.predictedEndingBalanceIdentity, view.incomeUnavailableReason],
      [1000, 'past', null, null, null, null, 'A scheduled pay deposit was still missing at the close of this period.'], 'past pay without a deposit is blank');
    for (const key of ['incomeTotal', 'available', 'predictedEndingBalanceTerms', 'predictedEndingBalanceIdentity']) view[key] = old[key];
    withheld++;
  });
  eq(withheld, 4, 'two past paydays, in both period lists');
}
// Amendment 3.8: the invented card owes 400. Its minimum is 47.39 now (43.21 without the statement, 0 once represented) and 43.21 in
// the November and December periods. Extra repayment takes at most the rest, and what is left after it moves by the same cents.
function setExtraRoomAside(copy, frozen, x) {
  const { opening, obligations } = x.data.plan, triangle = obligations.find(item => item.id === 'triangle');
  const now = opening.representedEvents.some(row => row.id === 'triangle') ? 0 : triangle.statementOccurrences ? 47.39 : 43.21;
  const room = held => incumbentAdvice.extraRoomBeyondMinimum(400, held), total = [copy.paydayAllocation.extraDebt, frozen.paydayAllocation.extraDebt];
  if (total[1].absorbable !== null) { eq([total[1].absorbable, total[0].absorbable], [400, room(now)], 'extra room is what the card owes beyond its minimum'); total[0].absorbable = 400; }
  for (const [views, olds] of [[copy.payPeriodViews, frozen.payPeriodViews], [copy.defaultView.calendarPeriods, frozen.defaultView.calendarPeriods]]) views.forEach((view, i) => {
    const old = olds[i], held = view.timelineRole === 'current' ? now : ['2026-11-06', '2026-12-04'].includes(view.start) ? 43.21 : 0;
    if (!(old.extraDebt?.allocated > room(held))) return;
    eq(view.extraDebt.allocated, room(held), view.start + ': extra repayment stops at what is owed beyond the minimum');
    const more = Math.round((old.extraDebt.allocated - room(held)) * 100);
    view.extraDebt.allocated = old.extraDebt.allocated;
    for (const [owner, was] of [[view, old], [view.leftover, old.leftover]]) for (const key of ['afterDebtRepayment', 'afterBigPurchases', 'projectedEnding'])
      if (typeof was[key] === 'number') { eq(Math.round((owner[key] - was[key]) * 100), more, view.start + ': ' + key + ' keeps the difference'); owner[key] = was[key]; }
  });
}
// PA-4a-2b C7 (Muse #812 6541501158): a card-held close feeds no numeric
// dependent opening. In a card-held publication each projected period's
// opening-dependent chain is null (the frozen engine carried numbers), its
// sweep is null, and every other monetary or null publication still equals
// the frozen engine exactly. A card-clean publication is compared whole.
// Authorized change (#977 pre-review, lead ruling): a card minimum dated
// before its own firstDue is no longer listed. The frozen engine listed it
// as an in-opening row, counted in the printed period total and planned
// bills but deducted nowhere. Remove exactly those rows from the FROZEN
// publication (each validated), with their amounts from those two totals,
// so every other field is still compared.
function stripFirstDueStubs(advice) {
  const cents = n => Math.round(Number(n) * 100);
  const sub = (node, key, amount) => {
    if (node && typeof node[key] === 'number') node[key] = (cents(node[key]) - amount) / 100;
  };
  const seen = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node.bills)) {
      const stubs = node.bills.filter(row => row && row.settledInOpening === true);
      if (stubs.length) {
        let amount = 0;
        for (const row of stubs) {
          assert.equal(row.actual, null, 'a frozen firstDue stub carries no observed payment');
          amount += cents(Math.abs(Number(row.planned != null ? row.planned : row.amount)));
        }
        node.bills = node.bills.filter(row => !(row && row.settledInOpening === true));
        sub(node, 'totalBillsThisPeriod', amount);
        sub(node.budgetProgress && node.budgetProgress.bills && node.budgetProgress.bills.planned, 'amount', amount);
      }
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(advice);
  return advice;
}
function frozenEq(x, label = 'frozen monetary/null publications', r = publication(x, noCarryF).r) {
  const frozenR = frozenBad(stripFirstDueStubs(JSON.parse(JSON.stringify(publication(x, oldF).r))));
  const copy = incumbent(JSON.parse(JSON.stringify(r)));
  // The list of events still to pay (OD-089, read by scripts/assistant-packet.js) is newer than the frozen engine: the walk's own events.
  eq(copy.eventsToPay, copy.sim.events, label + ': events still to pay'); delete copy.eventsToPay;
  setUnprovedPastPayAside(copy, frozenR); setExtraRoomAside(copy, frozenR, x);
  if (cardsUnknown(r)) {
    incumbentAdvice.setBlankCardFiguresAside(copy, frozenR);
    incumbentAdvice.assertKnownCardFigures(recommendWithInventedCards(noCarryF, x.data.plan, NOW, { debts: x.data.debts }), frozenR);
    return eq(numbers(copy), numbers(frozenR), label);
  }
  eq(r.cardPurchaseCoverage.status, 'unavailable', label + ': card-held');
  const current = numbers(copy), frozen = numbers(frozenR);
  const chain = /^\/(payPeriodViews|defaultView\/calendarPeriods)\/(\d+)\/(opening|openingAsOf|openingSource|currentBalance|incomeAdded|leftover\/currentBalance)$/;
  const projected = (list, index) => {
    const p = list === 'payPeriodViews' ? r.payPeriodViews[index] : r.defaultView.calendarPeriods[index];
    return !!p && p.projected === true;
  };
  let nulled = 0;
  // Authorized addition (coverage authority, blocker 3): while card coverage is unavailable the
  // protected path is unavailable, and future costs and liquidity are withheld with it.
  // Its spending permission is a blank too, never the frozen engine's 0 (3.6).
  const withheld = /^\/paydayAllocation\/(essentials\/(weeklyCap|spendPermission)|liquidity\/(wanted|allocated)|futureCosts\/\d+\/(requiredNow|allocated|projectedByDeadline|shortfall|funded|uncertaintyFunded|margin|remaining|fundingMargin|deferred))$/;
  for (const key of new Set([...Object.keys(current), ...Object.keys(frozen)])) {
    const m = chain.exec(key);
    if (m && projected(m[1], Number(m[2]))) { eq(current[key], null, label + ': C7 null chain ' + key); nulled++; }
    else if (withheld.test(key)) eq(current[key], null, label + ': withheld with the unavailable protected path ' + key);
    else eq(current[key], frozen[key], label + ' ' + key);
  }
  ok(nulled > 0, label + ': the card-held scene withholds its dependent chain');
  for (const p of r.payPeriodViews.filter(p => p.projected)) eq(p.paydaySweep, null, label + ': no numeric sweep from a withheld close');
}
{
  const x = fixture(null), { r } = publication(x, noCarryF);
  frozenEq(x, 'control: the unchanged publication agrees', r);
  const changedBalance = { ...r, binding: { ...r.binding, balance: r.binding.balance + 0.01 } };
  assert.throws(() => frozenEq(x, 'one cent', changedBalance), /one cent/, 'a one-cent incumbent change is still detected'); checks++;
  const addedMoney = { ...r, unexpectedPublishedCash: 0 };
  assert.throws(() => frozenEq(x, 'added money', addedMoney), /added money/, 'unexpected monetary additions are not excluded'); checks++;
  const changedPublisher = { ...r, defaultView: { ...r.defaultView,
    billsAccountPeriodBalance: { ...r.defaultView.billsAccountPeriodBalance, source: 'page' } } };
  assert.throws(() => incumbent(changedPublisher), assert.AssertionError,
    'new namespace ownership is positively validated'); checks++;
}
const cases = [
  ['absent', null, undefined, false],
  ['partial', [sent({ amount: 46.38 })], 'partial', false],
  ['exact', [sent({ amount: 47.39 })], 'paid', true],
  ['excess', [sent()], 'paid', true],
  ['distinct partials make one full send', [sent({ amount: 20.13 }), sent({ debitId: 'invented-second-send', amount: 27.26 })], 'paid', true],
  ['duplicate identity cannot establish payment action', [sent({ amount: 30.13 }), sent({ amount: 30.13 })], 'unconfirmed', false],
  ...[
    [sent(), sent({ amount: 1 })],
    [sent({ amount: 1 }), sent()],
    [sent(), sent()],
    [sent(), sent({ scheduledDate: '2026-11-07' })],
    [sent({ scheduledDate: '2026-11-07' }), sent()],
    ...[{ intent: 'purchase-backfill' }, { intent: 'unconfirmed' },
      { pending: true }, { fundingAccountId: 'chequing-b' }]
      .flatMap(change => [[sent(), sent(change)], [sent(change), sent()]]),
  ].map((records, index) => ['conflicting identity ' + index, records, index === 4 ? undefined : 'unconfirmed', false]),
  ['unrelated backfill does not taint minimum', [sent(), sent({ debitId: 'invented-backfill', intent: 'purchase-backfill' })], 'paid', true],
  ...[{ pending: true }, { confirmed: false }, { intent: 'purchase-backfill' },
    { intent: 'unconfirmed' }, { amount: 0 }, { amount: -1 }, { currency: 'usd' },
    { fundingAccountId: 'chequing-b' }, { postedOn: '2026-10-06' },
    { scheduledDate: '2026-11-07' }].map(change => [JSON.stringify(change), [sent(change)], undefined, false]),
];
for (const [name, records, action] of cases) {
  const x = fixture(records), input = JSON.stringify(x.data), { r, period, row } = publication(x);
  eq(row.householdPaymentStatus, action, name + ': independent full/partial/no-recorded-action oracle');
  eq(JSON.stringify(x.data), input, 'read/render does not mutate financial data');
  frozenEq(x, 'every monetary/null publication unchanged ' + name);
  eq([row.date, row.occurrenceKey], ['2026-10-08', 'triangle@2026-10-07']);
  // Independent cents sum: 5,233 recurring + 4,739 statement.
  eq(Math.round(period.totalBillsThisPeriod * 100), 9972, 'both in-period requirements counted exactly once');
  if (action) {
    eq([row.status, row.issuerMinimumStatus, row.cashInclusionStatus, row.remaining],
      ['unconfirmed', 'unconfirmed', 'unconfirmed', null], 'Paid display cannot satisfy the lender or cash opening');
    eq([r.weekly, r.sim.ending], [null, null], 'unknown funding remains withheld');
    eq(Math.round(period.paidBills * 100), 0, 'household action does not increase confirmed settlement totals');
    eq(F.projectDebts(x.data.plan, x.data.debts, NOW, { debtHorizonDays: 10 }).byId.triangle.paid, 0,
      'observed principal is not reduced again');
    const html = Detail.html(row, x.data, {});
    if (action === 'unconfirmed') {
      ok(html.includes('Payment allocation unconfirmed') && !html.includes('Paid - money sent'));
      ok(!html.includes('invented-recorded-send') && !html.includes('<dt>Money sent</dt>'), 'conflicting send not presented as confirmed evidence');
    } else {
      ok(html.includes('Money sent') && html.includes('Lender minimum confirmation') && html.includes('Not confirmed'));
      ok(html.includes('2026-10-05') && !html.includes('invented-recorded-send'), 'date shown, audit identity private');
    }
  }
}
for (const reverse of [false, true]) {
  const x = fixture([sent()]);
  x.data.plan.obligations[1].sentPayments = [sent({ scheduledDate: '2026-09-30' })];
  if (reverse) x.data.plan.obligations.reverse();
  const { r, period } = publication(x);
  eq(period.bills.filter(row => ['triangle', 'mbna'].includes(row.id))
    .some(row => ['sent', 'paid', 'partial'].includes(row.householdPaymentStatus)), false, 'one debit reused across obligations cannot establish either action');
  frozenEq(x, 'cross-obligation conflict preserves every incumbent monetary field');
}
// Independent issuer settlement takes precedence over the household send's
// partial/estimated classification. The action qualifier and funding holds
// remain separate across every receipt, inclusion and identity combination.
for (const mode of ['partial', 'estimated']) for (const receipt of [false, true])
  for (const inclusion of [false, true]) for (const conflict of [false, true]) {
  const records = [sent({ ...(mode === 'partial' ? { amount: 23.11 } : {}),
    ...(inclusion ? { cashIncludedAsOf: NOW } : {}) })];
  if (conflict) records.push(sent({ amount: 1 }));
  const x = fixture(records);
  if (mode === 'estimated') delete x.data.plan.obligations[0].statementOccurrences;
  if (receipt) x.data.plan.opening.representedEvents.push({ id: 'triangle', date: '2026-10-07', effectiveAsOf: NOW });
  const immutable = JSON.stringify(x.data), { r, row } = publication(x), baseline = publication(x, oldF);
  const name = `${mode}: receipt=${receipt}, inclusion=${inclusion}, conflict=${conflict}`;
  eq(row.householdPaymentStatus, conflict ? 'unconfirmed' : mode === 'partial' ? 'partial' : 'sent', name + ': action remains separate');
  eq([row.status, row.settlement, row.remaining, row.issuerMinimumStatus, row.cashInclusionStatus],
    [baseline.row.status, baseline.row.settlement, baseline.row.remaining, baseline.row.issuerMinimumStatus, baseline.row.cashInclusionStatus], name + ': existing authority unchanged');
  frozenEq(x, name + ': all monetary/null publications unchanged');
  eq(JSON.stringify(x.data), immutable, name + ': read/render remains immutable');
  if (conflict || !receipt || !inclusion) eq(r.sim.ending, null, name + ': unresolved funding remains unavailable');
  else {
    eq(Math.round(F.simulate(x.data.plan, NOW, { horizonDays: 10, weeklyVariable: 0 }).ending * 100),
      173284, name + ': independent opening minus one other requirement plus one payroll, no repeated debit');
    eq(F.projectDebts(x.data.plan, x.data.debts, NOW, { debtHorizonDays: 10 }).byId.triangle.paid, 0,
      name + ': no repeated principal payment');
  }
}
for (const receipt of [false, true]) for (const inclusion of [false, true]) {
  const x = fixture([sent(inclusion ? { cashIncludedAsOf: NOW } : {})]);
  if (receipt) x.data.plan.opening.representedEvents.push({ id: 'triangle', date: '2026-10-07', effectiveAsOf: NOW });
  const { r, row } = publication(x);
  eq([row.issuerMinimumStatus, row.cashInclusionStatus], [receipt ? 'satisfied' : 'unconfirmed', inclusion ? 'included' : 'unconfirmed']);
  eq(r.sim.ending === null, !(receipt && inclusion), 'both separate confirmations needed to release cash publication');
  frozenEq(x);
  if (receipt && inclusion) {
    const sim = F.simulate(x.data.plan, NOW, { horizonDays: 10, weeklyVariable: 0 });
    eq(Math.round(sim.ending * 100), 173284, 'independent cash: 78517 - 5233 + 100000, only this Amazon cycle and no second Triangle debit');
  }
}
for (const receipt of [false, true]) for (const inclusion of [false, true]) {
  const x = fixture([sent(inclusion ? { cashIncludedAsOf: NOW } : {}), sent({ amount: 1 })]);
  if (receipt) x.data.plan.opening.representedEvents.push({ id: 'triangle', date: '2026-10-07', effectiveAsOf: NOW });
  const { r, row } = publication(x), html = Detail.html(row, x.data, {});
  eq(row.householdPaymentStatus, 'unconfirmed', 'conflict always withholds household action assurance');
  eq([row.issuerMinimumStatus, row.cashInclusionStatus], [receipt ? 'satisfied' : 'unconfirmed', inclusion ? 'included' : 'unconfirmed']);
  ok(html.includes('Payment allocation unconfirmed') && !html.includes('<dt>Money sent</dt>'));
  ok(html.includes('<dt>Lender minimum confirmation</dt><dd>' + (receipt ? 'Confirmed' : 'Not confirmed') + '</dd>'));
  frozenEq(x, 'settled conflict preserves incumbent money and funding holds');
}
{
  const x = fixture([sent()]); delete x.data.plan.obligations[0].statementOccurrences;
  const { r, row } = publication(x);
  eq(row.householdPaymentStatus, 'sent', 'estimated requirement does not establish complete payment');
  ok(Detail.html(row, x.data, {}).includes('full required amount is not confirmed'));
  frozenEq(x);
}
// The old engine deliberately rolled a prior statement into every comparison.
// Exercise that policy change separately from the monetary parity matrix above.
{
  const { r, period } = publication(fixture([sent()], true));
  const holders = r.payPeriodViews.filter(v => v.bills.some(b => b.id === 'mbna-aug31'));
  eq(holders.map(v => v.timelineRole), ['past'], 'the earlier statement stays in its own period');
  const earlier = holders[0].bills.find(b => b.id === 'mbna-aug31');
  eq([earlier.date, earlier.paidState, earlier.remaining], ['2026-08-31', 'not-paid', 31.17]);
  const current = period.bills.find(b => b.id === 'mbna');
  eq([current.date, current.planned], ['2026-09-30', 52.33]);
  eq(Math.round(period.totalBillsThisPeriod * 100), 9972, 'only the two current minimums count');
}
console.log('Recorded Bills action: ' + checks + ' assertions passed.');
module.exports = { fixture, sent, publication, NOW };
