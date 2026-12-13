'use strict';
// Two defects in how a past period's surplus is sourced (invented data only):
//  1. A saved transfer still wins. A saved formula can precede a newly proved transfer.
//  2. A transfer surplus counts only when both sides of the Bills-to-savings transfer are posted and paired (rule 17).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const Live = require('../scripts/live-plan');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');

const CLOSING = '2026-10-09', NEW = '2026-10-23';
const MIDNIGHT = '2026-10-23T07:00:00Z', RELOAD = '2026-10-23T07:01:00Z';
const INCOME = 1400, SAVED_SWEEP = 87.65, LATER_SWEEP = 55.5;

// legs: 'both' = a posted Bills debit and its posted savings credit; 'bills' = the Bills debit alone; 'savings' = the
// savings credit alone. Each leg and its balance effect are controlled independently.
function reading(instant, sweep, legs = 'both', learned = false) {
  const w = H.baseWorld(NEW);
  w.budget[0].plannedPayday = 300;
  w.transactions = [CLOSING, NEW].map(date => H.lm({ date, amount: -INCOME, account: 'chequing-a',
    category: 'Payroll', payee: 'Invented employer' }));
  if (learned) {
    w.transactions.push(
      H.lm({ date: '2026-10-22', amount: 10, account: 'chequing-a', category: 'Transfer', payee: 'AB986 TFR-TO 8801' }),
      H.lm({ date: '2026-10-22', amount: -10, account: 'savings', category: 'Transfer', payee: 'AB986 TFR-FR 7701' }));
  }
  if (sweep) {
    if (legs !== 'savings') w.transactions.push(H.lm({ date: NEW, amount: sweep, account: 'chequing-a', category: 'Transfer', payee: learned ? 'AB987 TFR-TO 8801' : 'AB987 TFR-TO ACCT' }));
    if (legs !== 'bills') w.transactions.push(
      H.lm({ date: NEW, amount: -sweep, account: 'savings', category: 'Transfer', payee: learned ? 'AB987 TFR-FR 7701' : 'AB987 TFR-FR ACCT' }));
  }
  w.accounts.find(a => a.id === 'chequing-a').value += INCOME - (sweep && legs !== 'savings' ? sweep : 0);
  if (sweep && legs !== 'bills') w.accounts.find(a => a.id === 'savings').value += sweep;
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
const documentOf = (input, history) => ({ ...Live.fromObservation(input).data, periodHistory: history });

function savedClose(sweep = SAVED_SWEEP) {
  return Pg.project(History.captureClosing(reading(MIDNIGHT, sweep), { now: () => new Date(MIDNIGHT) }));
}
async function surplusOf(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  page.selectPeriod(CLOSING);
  return page.context().recommendation.payPeriodViews.find(p => p.start === CLOSING).stackSummary.surplus;
}

test('the saved close surplus wins over a later live posted transfer in the window', async () => {
  const record = savedClose();
  assert.equal(record.content.publication.closeStackSurplus.amount, SAVED_SWEEP);
  // The close was read before the later live observation; the live window now holds a different paired transfer.
  record.content.publication.paydayTransferReadAt = MIDNIGHT;
  const surplus = await surplusOf(documentOf(reading(RELOAD, LATER_SWEEP), [record]));
  assert.equal(surplus.amount, SAVED_SWEEP);
});

test('a later proved sweep replaces the formula on screen only, with the close one tap away', async () => {
  const record = savedClose(0);
  record.content.publication.paydayTransferReadAt = MIDNIGHT;
  const before = structuredClone(record);
  const saved = record.content.publication.closeStackSurplus;
  assert.equal(saved.basis, 'period-formula');
  assert.notEqual(saved.amount, LATER_SWEEP);
  const live = documentOf(reading(RELOAD, LATER_SWEEP), [record]);
  const page = await loadStackPage({ data: live });
  page.selectPeriod(CLOSING);
  const view = page.context().recommendation.payPeriodViews.find(p => p.start === CLOSING);
  assert.equal(view.stackSummary.surplus.amount, LATER_SWEEP);
  assert.equal(view.stackSummary.surplus.basis, 'posted-payday-transfer');
  assert.equal(view.stackSummary.surplus.asOf, NEW);
  assert.equal(view.closeStackSurplus.amount, saved.amount);
  assert.deepEqual(record, before);
  const html = page.blockHtml('waterfall');
  assert.match(html, /Transferred Oct 23/);
  assert.match(html, /<details[^>]*data-original-close/);
  assert.ok(html.includes(saved.asOf), 'the saved figure keeps its original date');
  for (const legs of ['savings', 'bills']) {
    const one = await surplusOf(documentOf(reading(RELOAD, LATER_SWEEP, legs), [record]));
    assert.equal(one.amount, saved.amount, legs);
  }
  const stale = await surplusOf(documentOf(reading(MIDNIGHT, LATER_SWEEP), [record]));
  assert.equal(stale.amount, saved.amount);
  const incomplete = documentOf(reading(RELOAD, LATER_SWEEP), [record]);
  incomplete.liveOverlay.currentPeriodActuals.transactionCoverage = 'incomplete';
  assert.equal((await surplusOf(incomplete)).amount, saved.amount);
  const legacy = structuredClone(incomplete);
  delete legacy.periodHistory[0].content.publication.closeStackSurplus;
  assert.notEqual((await surplusOf(legacy)).basis, 'posted-payday-transfer');
  legacy.periodHistory = [];
  assert.notEqual((await surplusOf(legacy)).basis, 'posted-payday-transfer');
});

test('one posted leg alone (the Bills debit or the savings receipt) is not proof of a surplus', async () => {
  const legacy = savedClose();
  delete legacy.content.publication.closeStackSurplus;
  delete legacy.content.publication.paydayTransferDate;
  legacy.content.publication.paydayTransferReadAt = MIDNIGHT;
  const paired = await surplusOf(documentOf(reading(RELOAD, LATER_SWEEP, 'both', true), [structuredClone(legacy)]));
  assert.equal(paired.amount, LATER_SWEEP, 'control: both sides posted and paired is accepted');
  const oneSided = await surplusOf(documentOf(reading(RELOAD, LATER_SWEEP, 'bills', true), [structuredClone(legacy)]));
  assert.notEqual(oneSided.amount, LATER_SWEEP, 'the Bills side alone is not accepted');
  assert.equal(oneSided.amount, null);
  const savingsOnly = await surplusOf(documentOf(reading(RELOAD, LATER_SWEEP, 'savings', true), [structuredClone(legacy)]));
  assert.notEqual(savingsOnly.amount, LATER_SWEEP, 'the savings receipt alone is not accepted either');
  assert.equal(savingsOnly.amount, null);
});

test('an out-of-window archived period cannot block a later qualified correction', async () => {
  const Capture = require('../scripts/period-history-refresh-capture');
  const earlier = { kind: 'closing', period: { start: '2026-01-02', end: '2026-01-15' } };
  const newer = savedClose().content;
  const input = reading(RELOAD, LATER_SWEEP, 'both', true);
  const now = () => new Date(RELOAD);
  async function run(transferPeriods, { failWrite = false } = {}) {
    const corrections = [];
    const store = {
      read: async () => [earlier, newer],
      append: async ({ candidate }) => {
        if (candidate.content.kind === 'actual-correction') {
          corrections.push(candidate.content);
          if (failWrite) throw Object.assign(new Error('archive failed'), { code: 'history-commit-uncertain' });
        }
        return { status: 'appended' };
      },
    };
    const result = await Capture.captureOnce({ input, store, now, transferPeriods });
    return { result, corrections };
  }
  const control = await run([newer.period]);
  assert.equal(control.result.closing, 'appended');
  assert.equal(control.corrections.length, 1);
  assert.equal(History.paydayCorrection(control.corrections[0]), true);
  assert.equal(control.corrections[0].period.start, CLOSING);

  const mixed = await run([earlier.period, newer.period]);
  assert.deepEqual(mixed, control, 'same qualified correction with or without the unavailable older period');
  const failed = await run([earlier.period, newer.period], { failWrite: true });
  assert.equal(failed.corrections.length, 1);
  assert.equal(failed.result.closing, 'history-commit-uncertain', 'a store write failure is not a period-local skip');
});
