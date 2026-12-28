'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Fixture = require('../fixtures/budget-surface-data');
const { loadStackPage } = require('../lib/budget-page-harness');
const { assertBillPeriod } = require('../lib/stack-bill-payment');
const { provider } = require('../test-server-observation-memory');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const { buildPacket } = require('../../scripts/assistant-packet');

const ROOT = path.resolve(__dirname, '..', '..');
const IDENTITY = path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json');
const YESTERDAY = '2026-08-27';
const PAYDAY = '2026-08-28';
const BEFORE = '2026-08-14';
const END = '2026-09-10';
const OLD_UTILITY = { id: 'invented-yesterday', label: 'Invented Old Utility', date: YESTERDAY, amount: 70 };
const NEW_UTILITY = { id: 'invented-today', label: 'Invented New Utility', date: PAYDAY, amount: 90 };
const IDENTITY_RULES = { ...Fixture.identity, rules: [...Fixture.identity.rules, {
  eventId: OLD_UTILITY.id, payeePattern: OLD_UTILITY.label, atlasAccountId: 'chequing-a', direction: 'debit',
}] };

function inventedPlan() {
  const data = Fixture.canonical();
  data.plan.income = data.plan.income.filter(row => row.id === 'payroll');
  data.plan.bills = [
    OLD_UTILITY,
    NEW_UTILITY,
  ].map(row => ({ ...row, frequency: 'once', confidence: 'confirmed', payingAccount: 'chequing-a' }));
  data.plan.obligations = [];
  data.plan.commitments = [];
  for (const row of data.plan.startingCash.breakdown) row.evidenceDate = Fixture.OPENING;
  return data;
}

function bankReading({ evidenceDay = YESTERDAY, requestDay = PAYDAY, paydayPosted = false, utilityPosted = false } = {}) {
  const payload = Fixture.payload();
  payload.fetchedAt = requestDay + 'T18:00:00.000Z';
  payload.tags = [];
  payload.transactionWindow.endDate = requestDay;
  for (const account of payload.accounts) {
    account.balance_last_update = evidenceDay + 'T17:55:00.000Z';
    account.updated_at = account.balance_last_update;
  }
  payload.accounts[0].balance = paydayPosted ? 3815 : 1215;
  if (paydayPosted) payload.transactions.push({ ...payload.transactions[0], id: 921717, date: PAYDAY });
  if (utilityPosted) {
    payload.accounts[0].balance -= OLD_UTILITY.amount;
    payload.transactions.push({ ...payload.transactions[1], id: 921719, date: YESTERDAY,
      amount: OLD_UTILITY.amount, payee: OLD_UTILITY.label, original_name: OLD_UTILITY.label });
  }
  return payload;
}

async function serve(payload, { mock, replay } = {}) {
  const env = { ATLAS_LIVE_OVERLAY: 'live', ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt,
    LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
    ATLAS_LUNCHMONEY_API_BASE: mock?.base || 'http://127.0.0.1:9/v2',
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live' }) };
  if (mock) mock.payload(payload);
  const evidence = replay || (!mock ? { schema: Memory.SCHEMA, payload: Memory.sourceInputs(payload) } : null);
  let observation;
  const data = await Live.applyForServer(inventedPlan(), env, {
    ...(evidence ? { evidence } : {}),
    onObservation: value => { observation = value; },
  });
  return { data, observation };
}

async function render(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered', 'the invented served packet renders in the Stack Budget');
  const { recommendation } = page.context();
  const current = recommendation.payPeriodViews.find(row => row.timelineRole === 'current');
  return { page, current, action: recommendation.currentPeriodAction, recommendation };
}


function historicalBillFacts(ended) {
  const bill = ended.bills.find(row => row.id === OLD_UTILITY.id);
  const actual = ended.budgetProgress.bills.actual;
  return {
    bill: [bill.status, bill.paidState, bill.stackBillPaid, bill.amount, bill.actual, bill.remaining],
    totals: [ended.totalBillsThisPeriod, ended.unconfirmedBills, ended.remainingBills],
    actual: [actual.amount, actual.trust, actual.completeness, actual.evidence.length],
  };
}

function checkAssistantSchedule(data, view, bill) {
  const packet = buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now: bill.date + 'T18:00:00Z' });
  const next = packet.current.nextSignificantObligations;
  for (const item of [next.nextDue, next.nextPaymentOut]) {
    assert.deepEqual([item.date, item.label, item.amount, item.daysUntil], [bill.date, bill.label, bill.amount, 0],
      'the assistant names the bill due on the household day');
  }
  assert.deepEqual(Array.from(view.action.todayActions, row => [row.id, row.date, row.amount]),
    [[bill.id, bill.date, bill.amount]], 'the selected Budget action agrees with the invented bill');
  return packet.forecast;
}

async function proveCanonicalScheduleDate() {
  const data = inventedPlan();
  data.meta.asOf = YESTERDAY;
  data.debts = [];
  delete data.plan.cardPurchaseCoverage;
  data.plan.bills = data.plan.bills.filter(row => row.id === NEW_UTILITY.id);
  assert.equal(data.liveOverlay, undefined);
  const { page, action, recommendation } = await render(data);
  assert.equal(action.asOf, YESTERDAY, 'the page plans on the served day, not the opening day');
  const F = page.context().Forecast;
  const packet = buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {},
    now: YESTERDAY + 'T18:00:00Z' });
  const { nextDue, nextPaymentOut } = packet.current.nextSignificantObligations;
  const stackDue = F.nextDue(recommendation.sim.events, action.asOf);
  const stackPayment = F.nextPaymentOut(recommendation.sim.events, action.asOf);
  assert.deepEqual([stackDue.due, stackDue.daysUntil, stackPayment.date, stackPayment.daysUntil],
    [PAYDAY, 1, PAYDAY, 1], 'the fixture has exactly one day until the next bill and payment');
  assert.deepEqual([nextDue.date, nextDue.daysUntil, nextPaymentOut.date, nextPaymentOut.daysUntil],
    [stackDue.due, stackDue.daysUntil, stackPayment.date, stackPayment.daysUntil]);
  assert.equal(packet.metadata.effectiveAsOf, YESTERDAY);
  assert.equal(packet.metadata.canonicalAsOf, Fixture.OPENING, 'the opening keeps its own provenance');
  assert.equal(packet.metadata.liveObservationAsOf, null, 'the served day is not a live reading');
}

async function provePaydayPreviousDayBudget() {
  await proveCanonicalScheduleDate();
  const mock = await provider({ accountId: 731717 });
  const realRead = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(IDENTITY_RULES);
    if (typeof file === 'string' && path.resolve(file) === path.join(ROOT, 'data.json')) throw new Error('invented input required');
    return realRead.call(fs, file, ...args);
  };
  try {
    const before = await serve(bankReading({ requestDay: YESTERDAY }));
    assert.equal(before.observation.qualified, true, 'before payday the own-day bank reading qualifies');
    const beforeView = await render(before.data);
    assert.equal(beforeView.current.start, BEFORE, 'before payday the Aug 14 cycle still owns the view');
    assert.equal(beforeView.action.todayActions.some(row => row.id === 'invented-yesterday'), true,
      'the old utility is a today action on its own date');

    const atLimit = bankReading();
    atLimit.accounts[1].balance_last_update = YESTERDAY + 'T16:55:00.000Z';
    const morning = await serve(atLimit, { mock });
    assert.equal(morning.observation.qualified, true, 'a complete previous-day bank reading qualifies on payday');
    assert.equal(morning.observation.cashEvidenceAt, YESTERDAY + 'T17:55:00.000Z');
    assert.equal(morning.data.meta.asOf, YESTERDAY, 'the source document retains the bank day');
    assert.equal(morning.data.plan.opening.asOf, YESTERDAY, 'the cash opening stays dated to evidence');
    assert.equal(morning.data.liveOverlay.effectiveAsOf, YESTERDAY);
    assert.equal(morning.data.liveOverlay.observedCash.asOf, YESTERDAY);
    assert.equal(morning.data.liveOverlay.currentPeriodActuals.coverageThrough, YESTERDAY,
      'the dated report does not claim today’s postings');
    assert.deepEqual(morning.data.plan.startingCash.breakdown.slice(0, 2).map(row => [row.value, row.evidenceDate]),
      [[1215, YESTERDAY], [160, YESTERDAY]], '1,215 + 160 is still the prior bank stock');
    const morningView = await render(morning.data);
    assert.deepEqual([morningView.page.selectedKey(), morningView.current.start, morningView.current.end],
      [PAYDAY, PAYDAY, END], '#1717: This pay period begins on payday even with yesterday’s bank reading');
    // #2076: the Stack cash-details panel prints the same plain Bills figure
    // for either published trust, while keeping the separate funding-state explanation.
    const estimatedData = structuredClone(morning.data);
    for (const bill of estimatedData.plan.bills) {
      bill.confidence = bill.amountConfidence = bill.dateConfidence = 'estimated';
    }
    const estimatedView = await render(estimatedData);
    assert.equal(estimatedView.current.periodBillLoadTrust, 'estimated');
    const estimatedPanel = estimatedView.page.document.__root.querySelector('#stack-budget-today-evidence').innerHTML;
    assert.match(estimatedPanel, /\$90\.00/);
    assert.doesNotMatch(estimatedPanel, /\(not confirmed\)/i, '#2076: no estimate-derived label beside the figure');
    assert.doesNotMatch(estimatedPanel, /confirm/i, 'no confirmation wording (Amendment 3.3)');
    const calculatedPanel = morningView.page.document.__root.querySelector('#stack-budget-today-evidence').innerHTML;
    assert.equal(morningView.current.periodBillLoadTrust, 'calculated');
    assert.match(calculatedPanel, /\$90\.00/);
    assert.doesNotMatch(calculatedPanel, /\(not confirmed\)/i);
    const header = morningView.page.document.__root.querySelector('[data-stack-period-head]').innerHTML;
    assert.match(header, /This pay period/, 'the active Stack heading keeps its established wording');
    assert.deepEqual(Array.from(morningView.action.todayActions, row => [row.id, row.date, row.amount]),
      [['invented-today', PAYDAY, 90]], '#1717: the payday action names the $90 bill and leaves the $70 bill on its own day');
    assert.deepEqual(Array.from(morningView.action.thisPaydayDue, row => [row.id, row.planned, row.remaining, row.actual, row.allocated]),
      [['invented-today', 90, 90, null, null]], 'the review list shows scheduled dues at their own amounts without a cash allocation');
    const newPay = morningView.current.income.find(row => row.id === 'payroll' && row.date === PAYDAY);
    assert.deepEqual([newPay.amount, newPay.actual, newPay.alreadyInCash, newPay.status, newPay.confidence],
      [2600, null, false, 'arriving', 'estimated'], 'the planned payroll remains a $2,600 estimate until the bank sees it');
    assert.deepEqual([morningView.current.available, morningView.current.periodBillLoad, morningView.current.afterBills,
      morningView.current.incomeTrust, morningView.current.afterBillsTrust],
      [2600, 90, 2510, 'estimated', 'estimated'], 'the new period uses $2,600 less its own $90 bill, as an estimate');
    assert.equal(morningView.current.fromTodayFunding?.status, 'unavailable', 'prior-day stock admits no from-today proposal');
    assert.equal(morning.data.refreshTrust.remainingClaim, 'unavailable', 'the refreshed calendar does not certify today’s actuals');
    assert.equal(morningView.recommendation.defaultView.budgetDigest.spentReady, false, 'the digest does not report unobserved zero spending');
    assert.equal(morningView.recommendation.defaultView.currentBalancePublication.effectiveDate, YESTERDAY,
      'the displayed Bills reading still carries the bank date');
    assert.equal(JSON.stringify(morningView.recommendation.sim), JSON.stringify(beforeView.recommendation.sim),
      'switching the calendar preserves the whole dated cash walk, including the unresolved old utility');
    const ended = morningView.recommendation.payPeriodViews.find(row => row.start === BEFORE);
    assert.equal(ended.timelineRole, 'past', 'the previous cycle is shown in history');
    assert.equal(ended.fromTodayFunding, undefined, 'the previous cycle does not own Today funding');
    const unposted = { bill: ['planned', 'not-paid', false, 70, null, 70], totals: [70, 70, 0],
      actual: [null, 'unavailable', 'partial', 0] };
    assert.deepEqual(historicalBillFacts(ended), unposted,
      'the $70 historical bill stays outstanding and unconfirmed');
    assertBillPeriod(morningView.page, BEFORE, OLD_UTILITY, { paid: false, trust: 'calculated' });
    const unknownIncome = structuredClone(morning.data);
    unknownIncome.plan.income[0].confidence = 'unknown';
    const unknownView = await render(unknownIncome);
    assert.equal(unknownView.current.incomeTrust, 'unavailable', 'unknown income trust is never promoted by the calendar change');

    assert.ok(morning.observation.evidence, 'the provider read qualifies its original source for replay');
    const replayed = await serve(atLimit, { replay: morning.observation.evidence });
    assert.deepEqual(replayed.data, morning.data, 'replay preserves the calendar and the original bank date');

    const paidMorning = await serve(bankReading({ utilityPosted: true }));
    assert.equal(paidMorning.observation.qualified, true, 'the prior-day payment is covered by the bank reading');
    const paidView = await render(paidMorning.data);
    const paidEnded = paidView.recommendation.payPeriodViews.find(row => row.start === BEFORE);
    assert.deepEqual(historicalBillFacts(paidEnded), {
      bill: ['PAID', 'paid', true, 70, 70, 0], totals: [70, 0, 0], actual: [70, 'calculated', 'complete', 1],
    }, 'a matched posted debit in the prior-day reading settles the old utility once');
    assertBillPeriod(paidView.page, BEFORE, OLD_UTILITY, { paid: true, trust: 'calculated' });

    const overLimit = structuredClone(atLimit);
    overLimit.accounts[1].balance_last_update = YESTERDAY + 'T16:54:00.000Z';
    const stale = await serve(overLimit);
    assert.deepEqual([stale.observation.qualified, stale.data.liveOverlay.paydayViewAsOf], [false, undefined],
      'a previous-day cash cohort beyond 60 minutes cannot roll the calendar');
    const newerPosting = bankReading();
    newerPosting.transactions.push({ ...newerPosting.transactions[2], id: 921718, date: PAYDAY });
    const mixed = await serve(newerPosting);
    assert.deepEqual([mixed.observation.qualified, mixed.data.liveOverlay.paydayViewAsOf], [false, undefined],
      'a newer posting beside the prior bank reading keeps the incumbent hold');
    const nonPayday = await serve(bankReading({ evidenceDay: '2026-08-26', requestDay: YESTERDAY }));
    assert.deepEqual([nonPayday.observation.qualified, nonPayday.data.meta.asOf, nonPayday.data.liveOverlay.paydayViewAsOf],
      [true, '2026-08-26', undefined], 'between paydays a qualifying previous-day reading keeps its incumbent calendar');

    const after = await serve(bankReading({ evidenceDay: PAYDAY, paydayPosted: true }));
    assert.equal(after.observation.qualified, true, 'the same-day payroll reading still qualifies');
    assert.equal(after.data.meta.asOf, PAYDAY, 'the same-day reading keeps its own date');
    const afterView = await render(after.data);
    assert.deepEqual([afterView.current.start, afterView.current.end], [PAYDAY, END], 'the period stays selected after sync');
    const afterEnded = afterView.recommendation.payPeriodViews.find(row => row.start === BEFORE);
    // Operating Manual, month end: this reading holds the whole finished period and no debit in it could be the bill. It is unpaid, not unread.
    assert.deepEqual(historicalBillFacts(afterEnded), { ...unposted, actual: [0, 'calculated', 'complete', 1] },
      'payroll posting does not settle the prior utility');
    const [stillDue] = afterEnded.budgetProgress.bills.actual.evidence;
    assert.deepEqual([stillDue.id, stillDue.actual, stillDue.unpaid, afterEnded.paidBills], [OLD_UTILITY.id, 0, 70, 0],
      'the bill is not paid and its whole 70 is still due');
    assert.deepEqual([afterEnded, paidEnded].map(row => [row.stackSummary.surplus.terms.bills, row.stackSummary.surplus.amount]),
      [[70, 685.51], [70, 685.51]], 'Surplus 2,600 - 70 - 1,844.49: not a cent higher than with the bill paid');
    assertBillPeriod(afterView.page, BEFORE, OLD_UTILITY, { paid: false, trust: 'calculated' });
    const income = afterView.current.income.find(row => row.id === 'payroll' && row.date === PAYDAY);
    assert.equal(income.status, 'received', 'the matching posted payroll is received after sync');
    assert.equal(after.data.liveOverlay.paydayViewAsOf, undefined, 'the same-day path needs no separate display date');
    assert.deepEqual([income.actual, income.confidence], [-2600, 'confirmed'], 'the actual payroll keeps its posted evidence and trust');

    const yesterday = checkAssistantSchedule(before.data, beforeView, OLD_UTILITY);
    const synced = checkAssistantSchedule(after.data, afterView, NEW_UTILITY);
    for (const [forecast, cash, due] of [[yesterday, 1215 + 160, 70], [synced, 3815 + 160, 90]]) {
      assert.equal(forecast.paydayAllocation.obligations.allocated, due);
      assert.equal(forecast.paydayAllocation.runningLeftover.afterBills, cash - due);
      assert.equal(forecast.currentPeriodAction.currentShortfall, false);
    }

    const scheduled = checkAssistantSchedule(morning.data, morningView, NEW_UTILITY);
    const action = scheduled.currentPeriodAction;
    assert.equal(action.scheduledActionsOnly, true);
    assert.equal(action.asOf, PAYDAY);
    assert.deepEqual(action.todayActions.map(row => [row.id, row.date, row.amount]),
      Array.from(morningView.action.todayActions, row => [row.id, row.date, row.amount]));
    assert.equal(action.bills.find(row => row.id === NEW_UTILITY.id).actual, null);
    assert.equal(action.currentShortfall, null, 'a reading before payday cannot settle the new shortfall verdict');
    assert.equal(action.weeklyCap, null);
    assert.equal(scheduled.paydayAllocation.status, 'unavailable');
    assert.equal(scheduled.paydayAllocation.obligations, undefined);
    assert.equal(scheduled.paydayAllocation.runningLeftover, undefined);
  } finally {
    fs.readFileSync = realRead;
    await mock.close();
  }
}

module.exports = { provePaydayPreviousDayBudget, inventedPlan, bankReading, serve, IDENTITY, IDENTITY_RULES, YESTERDAY, PAYDAY };

if (require.main === module) {
  provePaydayPreviousDayBudget().then(() => console.log('PASS payday with a previous-day bank reading (#1717)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
