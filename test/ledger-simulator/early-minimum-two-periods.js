'use strict';
// TL D125 (F5; rules 3.7, 3.8). A card minimum due after payday, paid from Bills before it, was deducted in no period: the closed
// period deducts its own bills only, and the new period released it as already settled. Hand values: income 1,400 a period; the
// closed period deducts what it spent, the new one its Budget 400 and the minimum 60 once. Invented data only.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');
const Live = require('../../scripts/live-plan');

const CLOSED = '2026-10-09', OPENED = '2026-10-23', CARD = { id: 'travelvisa', providerId: 9101 };
const lm = row => H.lm(row.account === CARD.id ? { ...row, account: 'none', providerAccountId: CARD.providerId } : row);

function reading(rows, day, instant) {
  const w = H.baseWorld(day), label = 'Invented card';
  w.debts = [{ id: CARD.id, label, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: .2, limit: 5000,
    evidenceDate: day, statementCloseDay: 9 }];
  w.accounts.push({ ...CARD, role: 'revolving-credit', collection: 'debts', label, value: 500, held: true, raw: { credit_limit: 5000 } });
  for (const account of w.accounts) account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: instant };
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: CARD.id, effect: 'payment', frequency: 'once',
    date: '2026-10-27', amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.transactions = [CLOSED, OPENED].map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }))
    .concat(rows.filter(row => row.date <= day)).map(lm);
  w.planPatch = p => { p.opening.priorAsOf = OPENED; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(CLOSED) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function bothPeriods(rows) {
  const at = OPENED + 'T07:01:00Z';
  const saved = Pg.project(History.captureClosing(reading(rows, OPENED, at), { now: () => new Date(at) }));
  const data = { ...Live.fromObservation(reading(rows, '2026-10-24', '2026-10-24T18:00:00Z')).data, periodHistory: [saved] };
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const { surplus, credit } = page.context().recommendation.payPeriodViews.find(view => view.role === 'active').stackSummary;
  const row = credit.lines.find(line => line.id === CARD.id);
  return { closed: saved.content.publication.closeStackSurplus.amount, next: surplus.amount, settledRow: row.minimumSettledBeforePeriod === true };
}

const paid = (date, amount = 60) => [
  { account: 'chequing-a', amount, date, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
  { account: CARD.id, amount: -amount, date, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = amount => ({ account: CARD.id, amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

async function proveEarlyMinimumTwoPeriods() {
  for (const [name, rows, closed, next, settledRow] of [
    ['not paid', [], 1400, 940, false],
    ['paid before payday: held once, in the new period; the card row still shows it settled', paid('2026-10-21'), 1400, 940, true],
    ['the same beside 100 of closed-period groceries', [buy(100), ...paid('2026-10-21')], 1300, 940, true],
    ['paid after payday', paid('2026-10-24'), 1400, 940, false],
    ['half paid before payday', paid('2026-10-21', 30), 1400, 940, false],
  ]) assert.deepEqual(await bothPeriods(rows), { closed, next, settledRow }, name);
}

module.exports = { proveEarlyMinimumTwoPeriods };
if (require.main === module) proveEarlyMinimumTwoPeriods().then(() => console.log('PASS early minimum two periods'))
  .catch(error => { console.error(error); process.exitCode = 1; });
