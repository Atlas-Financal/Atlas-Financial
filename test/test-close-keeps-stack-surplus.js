'use strict';
// OD-099 (Dale, 2026-12-05). A saved pay period close keeps the exact Stack surplus the page published, with its basis,
// date and trust tag. Balance After Deductions is a different figure and must not stand in for it. Invented data only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const Live = require('../scripts/live-plan');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');

const CLOSING = '2026-10-09', LAST_DAY = '2026-10-22', NEW = '2026-10-23';
const MIDNIGHT = '2026-10-23T07:00:00Z', RELOAD = '2026-10-23T07:01:00Z';
const INCOME = 1400, SWEEP = 87.65, DIFFERENT_BAD = 123.45;

function reading(instant, day, groceries, sweep = false) {
  const w = H.baseWorld(day);
  w.budget[0].plannedPayday = groceries;
  w.transactions = [CLOSING, NEW].map(date => H.lm({ date, amount: -INCOME, account: 'chequing-a',
    category: 'Payroll', payee: 'Invented employer' }));
  if (sweep) {
    w.transactions.push(
      H.lm({ date: NEW, amount: SWEEP, account: 'chequing-a', category: 'Transfer', payee: 'AB987 TFR-TO ACCT' }),
      H.lm({ date: NEW, amount: -SWEEP, account: 'savings', category: 'Transfer', payee: 'AB987 TFR-FR ACCT' }));
    w.accounts.find(a => a.id === 'savings').value += SWEEP;
  }
  w.accounts.find(a => a.id === 'chequing-a').value += INCOME - (sweep ? SWEEP : 0);
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
const documentOf = (input, history) => ({ ...Live.fromObservation(input).data, periodHistory: history });

function savedClose() {
  const projection = Pg.project(History.captureClosing(reading(MIDNIGHT, NEW, 300, true), { now: () => new Date(MIDNIGHT) }));
  assert.equal(projection.content.period.start, CLOSING);
  return projection;
}
// The same saved close, with Balance After Deductions deliberately made a different figure, its ordinary transfer date kept.
function withDifferentBad(projection, edit) {
  const copy = JSON.parse(JSON.stringify(projection));
  const pub = copy.content.publication;
  pub.balanceAfterDeductions = pub.afterHouseholdBudget = DIFFERENT_BAD;
  edit?.(pub);
  return copy;
}

async function reopened(record) {
  const page = await loadStackPage({ data: documentOf(reading(RELOAD, NEW, 350), [record]) });
  assert.equal(page.status(), 'rendered');
  page.selectPeriod(CLOSING);
  const view = page.context().recommendation.payPeriodViews.find(p => p.start === CLOSING);
  assert.equal(view.capturedClose.source, 'period-history', 'the saved close, not a rebuild, is read');
  return { page, surplus: view.stackSummary.surplus };
}

test('the capture saves the published surplus with basis, date and tag, and nothing stronger', () => {
  const saved = savedClose().content.publication.closeStackSurplus;
  assert.ok(saved, 'a published surplus is saved');
  assert.equal(typeof saved.amount, 'number');
  assert.match(saved.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(typeof saved.basis, 'string');
  assert.ok(['calculated', 'estimated'].includes(saved.trust), 'never verified or unavailable');
});

test('reopened close reads the saved surplus, not Balance After Deductions', async () => {
  const original = savedClose();
  const kept = original.content.publication.closeStackSurplus;
  const record = withDifferentBad(original);
  assert.notEqual(record.content.publication.balanceAfterDeductions, kept.amount, 'the two closing results differ');
  const { page, surplus } = await reopened(record);
  assert.equal(surplus.amount, kept.amount);
  assert.equal(surplus.trust, kept.trust);
  assert.equal(surplus.asOf, kept.asOf);
  assert.equal(surplus.basis, kept.basis);
  const shown = (page.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount">([^<]*)</) || [])[1];
  assert.ok(shown, 'the waterfall prints the surplus');
  assert.ok(!shown.includes(DIFFERENT_BAD.toFixed(2)), 'Balance After Deductions never stands in for it');
});

test('a legacy close with only Balance After Deductions and no posted transfer leaves the surplus unavailable', async () => {
  const legacy = withDifferentBad(savedClose(), pub => { delete pub.closeStackSurplus; delete pub.paydayTransferDate; });
  const { surplus } = await reopened(legacy);
  assert.equal(surplus.amount, null);
  assert.equal(surplus.trust, 'unavailable');
});

test('a legacy close whose posted payday transfer is retained still shows that proved surplus', async () => {
  const legacy = withDifferentBad(savedClose(), pub => { delete pub.closeStackSurplus; });
  assert.ok(legacy.content.publication.paydayTransferDate, 'the ordinary transfer date is kept');
  const { surplus } = await reopened(legacy);
  assert.equal(surplus.amount, DIFFERENT_BAD);
  assert.equal(surplus.basis, 'posted-payday-transfer');
});

test('a transfer date cannot promote an estimated planning balance to actual Surplus', async () => {
  const record = withDifferentBad(savedClose(), pub => {
    delete pub.closeStackSurplus;
    pub.balanceAfterDeductionsTrust = 'estimated';
  });
  assert.equal(record.content.publication.paydayTransferDate, NEW);
  const { surplus } = await reopened(record);
  assert.notEqual(surplus.basis, 'posted-payday-transfer');
  assert.equal(surplus.amount, null);
});

test('a saved surplus never reads more certain than it was saved', async () => {
  const record = withDifferentBad(savedClose(), pub => { pub.closeStackSurplus.trust = 'estimated'; });
  assert.equal((await reopened(record)).surplus.trust, 'estimated');
  const stronger = withDifferentBad(savedClose(), pub => { pub.closeStackSurplus.trust = 'verified'; });
  assert.equal((await reopened(stronger)).surplus.amount, null, 'an unknown tag is not read');
});
