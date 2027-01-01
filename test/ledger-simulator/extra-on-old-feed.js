'use strict';
// Amendment 3.11: a payment that left the Bills account beyond the card's purchases and minimum is off Surplus once, whatever the card's own bank
// feed says. A feed that is days old may leave Surplus low, never high. Invented data only.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const fs = require('node:fs');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const { withInventedCards } = require('../lib/invented-card-evidence');
const { world } = loadWithInventedIdentity('card-coverage-aggregate-world');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');
const Live = require('../../scripts/live-plan');

const PAYDAYS = ['2026-10-09', '2026-10-23'], DAY = '2026-10-22', CARDS = { travelvisa: 9101, mbna: 9102 };
const NOTE = { travelvisa: 'card payment: Travel Visa', mbna: 'card payment: MBNA' };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);
const pay = (amount, day, { card = 'travelvisa', from = 'chequing-a' } = {}) => [
  { account: from, amount, date: '2026-10-' + day, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: NOTE[card] },
  { account: card, amount: -amount, date: '2026-10-' + day, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = amount => ({ account: 'travelvisa', amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

// feed: the last day the paid card's own feed answered (null: never). rowsTo: the feed has none of its rows after that day.
function reading(rows, day, instant, { feed, rowsTo, payDown }) {
  const w = H.baseWorld(day), ids = Object.keys(CARDS);
  w.debts = ids.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 900, pending: 0, rate: .2,
    limit: 5000, evidenceDate: day, statementCloseDay: 9 }));
  for (const id of ids) w.accounts.push({ id, providerId: CARDS[id], role: 'revolving-credit', collection: 'debts', label: 'Invented card ' + id,
    value: 900, held: true, raw: { credit_limit: 5000 } });
  for (const account of w.accounts) {
    const at = account.id !== 'travelvisa' || feed === undefined ? instant : feed && feed + 'T18:00:00Z';
    account.raw = { ...account.raw, status: 'active', ...(at ? { plaid_last_successful_update: at } : {}) };
  }
  w.obligations = [['travelvisa', 160, '2026-10-13'], ['mbna', 50, '2026-10-14']].map(([debtId, amount, date]) => ({ id: 'min-' + debtId,
    label: 'Invented minimum', debtId, effect: 'payment', frequency: 'once', date, amount, payingAccount: 'chequing-a', confidence: 'confirmed' }));
  w.transactions = PAYDAYS.map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' })).concat(rows)
    .filter(row => row.date <= day && (row.account !== 'travelvisa' || !rowsTo || row.date <= rowsTo)).map(lm);
  w.planPatch = p => { p.opening.priorAsOf = PAYDAYS[day >= PAYDAYS[1] ? 1 : 0]; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(PAYDAYS[0]), ...(payDown ? { payDownOnly: ids } : {}) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
async function active(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return page.context().recommendation.payPeriodViews.find(view => view.role === 'active');
}
const open = async (rows, state) => (await active(Live.fromObservation(reading(rows, DAY, DAY + 'T18:00:00Z', state)).data)).stackSummary.surplus.amount;
const close = (rows, state) => { const at = PAYDAYS[1] + 'T07:01:00Z';
  return Pg.project(History.captureClosing(reading(rows, PAYDAYS[1], at, state), { now: () => new Date(at) })).content.publication.closeStackSurplus?.amount; };

async function proveExtraOnOldFeed() {
  // A card whose feed says nothing at all needs the silent-card repair (CROSS-1-P) as well.
  const silent = fs.readFileSync(require.resolve('../../public/forecast-card-purchase-matching.js'), 'utf8').includes('silentToday');
  if (!silent) console.log('NOT RUN: a card with no feed evidence at all (needs the silent-card repair)');
  const minimum = pay(160, '13'), other = pay(50, '14', { card: 'mbna' });
  // Income 1,400, Budget 400, minimums 160 and 50: 790 with nothing more paid. The close spent nothing of the 400: 1,190 less the same extra.
  for (const payDown of [false, true]) for (const [feedName, state] of [
    ['today', {}], ['two days old', { feed: '2026-10-20' }], ['old, its last rows before the payment', { feed: '2026-10-12', rowsTo: '2026-10-12' }],
    ...(silent ? [['none', { feed: null }], ['none, its last rows before the payment', { feed: null, rowsTo: '2026-10-12' }]] : []),
  ]) for (const [name, rows, hand, saved = hand + 400] of [
    ['the minimums only', [...minimum, ...other], 790],
    ['160 twice', [...minimum, ...pay(160, '19'), ...other], 630],
    ['160 on each card', [...minimum, ...pay(160, '13', { card: 'mbna' })], 680],
    ['15 more, in a second payment', [...minimum, ...pay(15, '15'), ...other], 775],
    ['100 more from the everyday account: nothing more leaves Bills', [...minimum, ...pay(100, '19', { from: 'chequing-b' }), ...other], 790],
    // Purchases seen before the feed stopped still count: repaying groceries the 400 holds takes nothing off again.
    ...(payDown ? [] : [['250 for 250 of groceries', [buy(250), ...pay(250, '19'), ...other], 950, null],
      ['300 for 250 of groceries', [buy(250), ...minimum, ...pay(140, '19'), ...other], 900, null]]),
  ]) {
    const what = (payDown ? 'pay-down cards, ' : 'everyday cards, ') + 'feed ' + feedName + ': ' + name, world = { ...state, payDown };
    assert.equal(await open(rows, world), hand, what);
    if (saved !== null) assert.equal(close(rows, world), saved, what + ', the close');
  }

  // Purchases an EARLIER period counted: repaying them takes nothing off again (income 1,000, Budget 150, minimum 60).
  const named = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa' };
  const receipt = { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' };
  const paid = (amount, date) => [['bills', amount, date, 'cash', named], ['card', -amount, date, 'credit', receipt]];
  const bought = ['card', 500, '2026-09-10', 'purchase'];
  for (const [name, rows, hand] of [
    // All 500 repay what came off already, and they meet the 60: 1,000 - 150 = 850. With 600, 100 more: 750.
    ['500 for 500 of them', [bought, ...paid(500, '2026-09-20')], 850],
    ['600 for 500 of them', [bought, ...paid(600, '2026-09-20')], 750],
    ['500 for 500 of which 200 was repaid then', [bought, ...paid(200, '2026-09-15'), ...paid(500, '2026-09-20')], 650],
  ]) {
    const input = world(rows, { asOf: '2026-09-21', minimumDate: '2026-09-28', windowStart: '2026-09-04', policy: { rule: 'aggregate-per-card-per-pay-period',
      opening: { asOf: '2026-09-04', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }, edit(x) {
      x.data.plan.obligations[0].amount = 60;
      x.data.plan.startingCash.breakdown[0].value = 2000;
      x.payload.accounts[0].balance += 1500;
      for (const account of x.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
      Object.assign(x.payload.accounts.at(-1), { last_fetch: '2026-09-20T18:00:00Z', plaid_last_successful_update: '2026-09-20T18:00:00Z' });
    } }), { data } = Live.fromObservation(input);
    data.debts = withInventedCards(input.asOf, data.debts);
    const view = await active(data);
    assert.deepEqual([view.stackSummary.surplus.amount, view.balanceAfterDeductions], [hand, hand], 'feed a day old: ' + name);
  }
}

module.exports = { proveExtraOnOldFeed };
if (require.main === module) proveExtraOnOldFeed().then(() => console.log('PASS extra on a card with an old feed'))
  .catch(error => { console.error(error); process.exitCode = 1; });
