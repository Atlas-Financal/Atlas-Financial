'use strict';
// TL D104/D107 (F2; amendment 3.3(2)). A posted card payment from the Bills account that no evidence ties to a card counts in
// full, once: the current pay period took it off Surplus, a closed one did not, so the close saved a Surplus too high by the
// whole payment. Hand values: income 1,400 less what was spent less the unidentified payments. Invented data only.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');

const CLOSED = '2026-10-09', NEXT = '2026-10-23', AT = '2026-10-23T07:01:00Z', LATER = '2026-10-24T18:00:00Z';
const CARD = { id: 'travelvisa', providerId: 9101 };
const lm = row => H.lm(row.account === CARD.id ? { ...row, account: 'none', providerAccountId: CARD.providerId } : row);

// One household with one card; `rows` are the closed period's transactions besides the two paydays, `edit` changes the world.
function reading(rows, instant = AT, edit) {
  const day = instant.slice(0, 10), w = H.baseWorld(day), label = 'Invented card';
  w.debts = [{ id: CARD.id, label, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: .2, limit: 5000,
    evidenceDate: day, statementCloseDay: 9 }];
  w.accounts.push({ ...CARD, role: 'revolving-credit', collection: 'debts', label, value: 500, held: true, raw: { credit_limit: 5000 } });
  w.transactions = [CLOSED, NEXT].map(date => lm({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }))
    .concat(rows.map(lm));
  w.planPatch = p => { p.opening.priorAsOf = NEXT; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(CLOSED) }; };
  edit?.(w);
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
const close = input => Pg.project(History.captureClosing(input, { now: () => new Date(input.payload.fetchedAt) }));
const saved = record => record.content.publication.closeStackSurplus;
// What the page prints for the closed period, from its saved close (or with none saved).
async function printed(input, history) {
  const page = await loadStackPage({ data: { ...Live.fromObservation(input).data, periodHistory: history } });
  assert.equal(page.status(), 'rendered');
  page.selectPeriod(CLOSED);
  return page.context().recommendation.payPeriodViews.find(view => view.start === CLOSED).stackSummary.surplus.amount;
}

const pay = (amount, extra) => ({ account: 'chequing-a', amount, date: '2026-10-20', category: 'Transfer', payee: 'AB123 TFR-TO C/C', ...extra });
const named = amount => [pay(amount, { notes: 'card payment: Travel Visa' }),
  { account: CARD.id, amount: -amount, date: '2026-10-20', category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = amount => ({ account: CARD.id, amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

async function proveClosedUnidentifiedPayment() {
  for (const [name, rows, hand] of [
    ['one payment of 200', [pay(200)], 1200],
    ['two payments, each once', [pay(200), pay(90, { date: '2026-10-15' })], 1110],
    ['200 beside 150 of card purchases', [buy(150), pay(200)], 1050],
    ['control: a pending payment, as in the current period', [pay(200, { pending: true })], null],
    ['control: no payment', [buy(150)], 1250],
  ]) {
    const record=close(reading(rows));
    // Still-present unmatched authorization is not proof no cash left.
    // A final 1400 could be high by 200 when it posts: keep it provisional.
    if(hand===null) {assert.equal(record.content.closingState,'provisional',name);assert.equal(saved(record)?.amount,undefined,name);}
    else assert.equal(saved(record).amount,hand,name);
  }

  const record = close(reading([pay(200)])), before = JSON.stringify(record);
  assert.equal(saved(record).trust, 'estimated', 'an unidentified payment never leaves the figure stronger than estimated');
  assert.equal(await printed(reading([pay(200)], LATER), []), 1200, 'the closed period with no saved close');
  assert.equal(await printed(reading([pay(200)], LATER), [record]), 1200, 'the reopened close takes it off once');
  // Identified after the close: the saved figure stands, and nothing is taken off again.
  assert.equal(await printed(reading(named(200), LATER), [record]), 1200, 'identified after the close');
  assert.equal(JSON.stringify(record), before, 'the saved close is not rewritten');
}

module.exports = { proveClosedUnidentifiedPayment };
if (require.main === module) proveClosedUnidentifiedPayment().then(() => console.log('PASS closed unidentified payment'))
  .catch(error => { console.error(error); process.exitCode = 1; });
