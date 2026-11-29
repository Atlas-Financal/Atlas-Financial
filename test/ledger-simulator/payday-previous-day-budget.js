'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Fixture = require('../fixtures/budget-surface-data');
const { loadBudgetPage, loadStackPage } = require('../lib/budget-page-harness');
const { provider } = require('../test-server-observation-memory');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');

const ROOT = path.resolve(__dirname, '..', '..');
const IDENTITY = path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json');
const YESTERDAY = '2026-08-27';
const PAYDAY = '2026-08-28';
const BEFORE = '2026-08-14';
const END = '2026-09-10';

function inventedPlan() {
  const data = Fixture.canonical();
  data.plan.income = data.plan.income.filter(row => row.id === 'payroll');
  data.plan.bills = [
    { id: 'invented-yesterday', label: 'Invented Old Utility', date: YESTERDAY, amount: 70 },
    { id: 'invented-today', label: 'Invented New Utility', date: PAYDAY, amount: 90 },
  ].map(row => ({ ...row, frequency: 'once', confidence: 'confirmed', payingAccount: 'chequing-a' }));
  data.plan.obligations = [];
  data.plan.commitments = [];
  for (const row of data.plan.startingCash.breakdown) row.evidenceDate = Fixture.OPENING;
  return data;
}

function bankReading({ evidenceDay = YESTERDAY, requestDay = PAYDAY, paydayPosted = false } = {}) {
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

async function provePaydayPreviousDayBudget() {
  const mock = await provider({ accountId: 731717 });
  const realRead = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(Fixture.identity);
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
    const header = morningView.page.document.__root.querySelector('[data-stack-period-head]').innerHTML;
    assert.match(header, /This pay period/, 'the active Stack heading keeps its established wording');
    assert.deepEqual(Array.from(morningView.action.todayActions, row => [row.id, row.date, row.amount]),
      [['invented-today', PAYDAY, 90]], '#1717: the payday action names the $90 bill and leaves the $70 bill on its own day');
    assert.deepEqual(Array.from(morningView.action.thisPaydayDue, row => [row.id, row.planned, row.remaining, row.actual, row.allocated]),
      [['invented-today', 90, 90, null, null]], 'the review list shows scheduled dues at their own amounts without a cash allocation');
    const classicHtml = loadBudgetPage().get('paydayAnswerHtml')({ plan: morning.data.plan, asOf: morning.data.meta.asOf,
      advice: morningView.recommendation, liveOverlay: morning.data.liveOverlay });
    assert.match(classicHtml, /Invented New Utility/, 'the served Classic action list names today’s bill');
    assert.doesNotMatch(classicHtml, /Invented Old Utility|Bills currently reserved:/,
      'the served Classic action list omits yesterday’s action and dated allocation');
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
    const unknownIncome = structuredClone(morning.data);
    unknownIncome.plan.income[0].confidence = 'unknown';
    const unknownView = await render(unknownIncome);
    assert.equal(unknownView.current.incomeTrust, 'unavailable', 'unknown income trust is never promoted by the calendar change');

    assert.ok(morning.observation.evidence, 'the provider read qualifies its original source for replay');
    const replayed = await serve(atLimit, { replay: morning.observation.evidence });
    assert.deepEqual(replayed.data, morning.data, 'replay preserves the calendar and the original bank date');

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
    const income = afterView.current.income.find(row => row.id === 'payroll' && row.date === PAYDAY);
    assert.equal(income.status, 'received', 'the matching posted payroll is received after sync');
    assert.equal(after.data.liveOverlay.paydayViewAsOf, undefined, 'the same-day path needs no separate display date');
    assert.deepEqual([income.actual, income.confidence], [-2600, 'confirmed'], 'the actual payroll keeps its posted evidence and trust');
  } finally {
    fs.readFileSync = realRead;
    await mock.close();
  }
}

module.exports = { provePaydayPreviousDayBudget };

if (require.main === module) {
  provePaydayPreviousDayBudget().then(() => console.log('PASS payday with a previous-day bank reading (#1717)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
