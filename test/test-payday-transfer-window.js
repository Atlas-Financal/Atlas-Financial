'use strict';
// #1796: Dale's window decision (#821 comment 7431852402, 2026-12-05 04:27 UTC):
// a paired, posted Bills-to-savings move dated on payday or up to 3 days after
// it counts as the closing surplus of the period that payday closes; anything
// later leaves that period's chip blank. Invented data only.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const History = require('../scripts/private-period-history');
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

test('a paired transfer on payday+4 leaves the chip blank', async () => {
  const surplus = await surplusOf(reading(DAY4, DAY4));
  assert.equal(surplus.amount, null);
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
