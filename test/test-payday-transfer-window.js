'use strict';
// #1796: Dale's window decision (#821 comment 7431852402, 2026-12-05 04:27 UTC):
// a paired, posted Bills-to-savings move dated on payday or up to 3 days after
// it counts as the closing surplus of the period that payday closes; anything
// later leaves that period's chip blank. Invented data only.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const Live = require('../scripts/live-plan');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');

const CLOSING = '2026-10-09', PAYDAY = '2026-10-23';
const DAY3 = '2026-10-26', DAY4 = '2026-10-27';
const INCOME = 1400, SWEEP = 87.65;

// A paired Bills-to-savings move dated `sweepDate`, observed on `asOf`.
function reading(asOf, sweepDate, sweep = SWEEP) {
  const w = H.baseWorld(asOf);
  w.budget[0].plannedPayday = 300;
  w.transactions = [CLOSING, PAYDAY].map(date => H.lm({ date, amount: -INCOME, account: 'chequing-a',
    category: 'Payroll', payee: 'Invented employer' }));
  if (sweep) {
    w.transactions.push(H.lm({ date: sweepDate, amount: sweep, account: 'chequing-a', category: 'Transfer', payee: 'AB987 TFR-TO ACCT' }));
    w.transactions.push(H.lm({ date: sweepDate, amount: -sweep, account: 'savings', category: 'Transfer', payee: 'AB987 TFR-FR ACCT' }));
  }
  w.accounts.find(a => a.id === 'chequing-a').value += INCOME - (sweep ? sweep : 0);
  if (sweep) w.accounts.find(a => a.id === 'savings').value += sweep;
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  const instant = asOf + 'T07:00:00Z';
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function surplusOf(input) {
  const page = await loadStackPage({ data: Live.fromObservation(input).data });
  assert.equal(page.status(), 'rendered');
  page.selectPeriod(CLOSING);
  return page.context().recommendation.payPeriodViews.find(p => p.start === CLOSING).stackSummary.surplus;
}

test('a paired transfer on payday+3 counts as the closing surplus', async () => {
  const surplus = await surplusOf(reading(DAY3, DAY3));
  assert.equal(surplus.amount, SWEEP);
  assert.equal(surplus.basis, 'posted-payday-transfer');
  assert.equal(surplus.asOf, DAY3);
});

// CORE1 seal 1 re-point (TL D18, Dec 19; TL ruling 22:05 PT; W\\FIXMAP1\\REPORT-FIXMAP1.md 2.6): a finished period with no
// saved close reads the ACTUALS figure (amendment 3.7 does not apply to a finished period): Surplus = actual income -
// actual bills - actual spending, unless the next-payday sweep to savings is identified on the ledger (payday+0..+3,
// #1796; never by timing alone, 3.1-3). A sweep on payday+4 is outside the window, so the actuals figure shows:
// by hand 1400 income - 0 bills - 0 spent = 1400. The window itself is unchanged (payday+3 still counts the sweep).
test('a paired transfer on payday+4 is not the surplus: the period reads its actuals, 1400', async () => {
  const surplus = await surplusOf(reading(DAY4, DAY4));
  assert.equal(surplus.amount, INCOME);
  assert.notEqual(surplus.basis, 'posted-payday-transfer');
});

test('a paired transfer on payday morning still counts (control)', async () => {
  const surplus = await surplusOf(reading(PAYDAY, PAYDAY));
  assert.equal(surplus.amount, SWEEP);
  assert.equal(surplus.basis, 'posted-payday-transfer');
  assert.equal(surplus.asOf, PAYDAY);
});

// The archive side: a saved close may carry a transfer date anywhere in the
// payday+0..payday+3 window, never later.
function closeContent(paydayTransferDate) {
  return { period: { start: CLOSING, end: '2026-10-22' },
    publication: { paydayTransferDate, balanceAfterDeductions: SWEEP, balanceAfterDeductionsTrust: 'calculated' } };
}

test('the archive accepts a saved transfer date in the payday+3 window', () => {
  assert.equal(History.paydayTransferAmount(closeContent(PAYDAY)), SWEEP);
  assert.equal(History.paydayTransferAmount(closeContent(DAY3)), SWEEP);
  assert.equal(History.paydayTransferAmount(closeContent(DAY4)), null);
});

// Atlas BLOCKERS FOUND on #2192 at 0e2826b9 (record 7440002113): the two date
// directions below. A saved close with a proved transfer, read warm against a
// newer observation, then cold again from the archive.
function savedCloseWithTransfer(asOf = PAYDAY) {
  const record = Pg.project(History.captureClosing(reading(asOf, asOf), { now: () => new Date(asOf + 'T07:00:00Z') }));
  assert.equal(record.content.publication.paydayTransferDate, asOf);
  assert.equal(record.content.publication.balanceAfterDeductions, SWEEP);
  delete record.content.publication.closeStackSurplus;
  record.content.publication.paydayTransferReadAt = asOf + 'T07:00:00Z';
  return record;
}
async function surplusWithHistory(input, history) {
  const page = await loadStackPage({ data: { ...Live.fromObservation(input).data, periodHistory: history } });
  assert.equal(page.status(), 'rendered');
  page.selectPeriod(CLOSING);
  return page.context().recommendation.payPeriodViews.find(p => p.start === CLOSING).stackSummary.surplus;
}

test('a newer cohort with only a later in-window pair keeps the retained earlier proved date', async () => {
  const surplus = await surplusWithHistory(reading(DAY3, DAY3, 55.5), [savedCloseWithTransfer()]);
  assert.equal(surplus.amount, SWEEP);
  assert.equal(surplus.asOf, PAYDAY);
  assert.equal(surplus.basis, 'posted-payday-transfer');
});

test('a same-day correction still updates the retained proved amount', async () => {
  const surplus = await surplusWithHistory(reading(DAY3, PAYDAY, 55.5), [savedCloseWithTransfer()]);
  assert.equal(surplus.amount, 55.5);
  assert.equal(surplus.asOf, PAYDAY);
  assert.equal(surplus.basis, 'posted-payday-transfer');
});

test('an even earlier pair in a newer cohort still wins (earliest-move rule)', async () => {
  const close = savedCloseWithTransfer(DAY3);
  const input = reading(DAY3, PAYDAY, 55.5);
  input.payload.fetchedAt = DAY3 + 'T08:00:00Z';
  const surplus = await surplusWithHistory(input, [close]);
  assert.equal(surplus.amount, 55.5);
  assert.equal(surplus.asOf, PAYDAY);
  assert.equal(surplus.basis, 'posted-payday-transfer');
});

// Archive dedupe for payday corrections: a proof is the same only when its
// date AND amount match.
function archiveRow({ kind, date, amount, fetchedAt, capturedAt, captureId, contentKey }) {
  return { captureId, capturedAt, contentKey,
    content: { period: { start: CLOSING, end: '2026-10-22' }, kind,
      reason: kind === 'actual-correction' ? History.PAYDAY_TRANSFER_CORRECTION : null,
      publication: date == null ? {} : { paydayTransferDate: date, balanceAfterDeductions: amount,
        balanceAfterDeductionsTrust: 'calculated' },
      provenance: { fetchedAt } } };
}
function archiveCandidate({ date, amount, fetchedAt, capturedAt, captureId }) {
  return { captureId, capturedAt,
    content: { period: { start: CLOSING, end: '2026-10-22' }, kind: 'actual-correction',
      reason: History.PAYDAY_TRANSFER_CORRECTION,
      publication: { paydayTransferDate: date, balanceAfterDeductions: amount, balanceAfterDeductionsTrust: 'calculated' },
      provenance: { fetchedAt } } };
}

test('the archive appends an earlier same-amount transfer instead of treating it as a duplicate', () => {
  const rows = [
    archiveRow({ kind: 'closing', date: null, amount: null, fetchedAt: '2026-10-23T07:00:00Z',
      capturedAt: '2026-10-23T07:00:00Z', captureId: 'c-closing', contentKey: 'k-closing' }),
    archiveRow({ kind: 'actual-correction', date: DAY3, amount: SWEEP, fetchedAt: '2026-10-26T07:00:00Z',
      capturedAt: '2026-10-26T07:05:00Z', captureId: 'c-corr1', contentKey: 'k-corr1' }),
  ];
  const earlier = archiveCandidate({ date: PAYDAY, amount: SWEEP, fetchedAt: '2026-10-27T07:00:00Z',
    capturedAt: '2026-10-27T07:00:00Z', captureId: 'c-earlier' });
  assert.equal(History.contract.planAppend(rows, earlier).status, 'append');
  const same = archiveCandidate({ date: DAY3, amount: SWEEP, fetchedAt: '2026-10-27T07:00:00Z',
    capturedAt: '2026-10-27T07:00:00Z', captureId: 'c-same' });
  assert.equal(History.contract.planAppend(rows, same).status, 'duplicate');
  const stale = archiveCandidate({ date: PAYDAY, amount: SWEEP, fetchedAt: '2026-10-25T07:00:00Z',
    capturedAt: '2026-10-27T07:00:00Z', captureId: 'c-stale' });
  assert.equal(History.contract.planAppend(rows, stale).status, 'duplicate');
});
