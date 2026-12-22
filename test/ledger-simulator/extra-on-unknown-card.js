'use strict';
// Amendments 3.11 and 3.3: what Bills paid an everyday card beyond its purchases and minimum is off the OPEN period's Surplus also while a
// card, this one or another, shows a dash. Such a reading may be low, never high. With every card known nothing moves
// (early-and-extra-payments.js). Invented data only. Income 1,400, Budget 400, minimums 160 and 50: 790 with nothing more paid.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const Live = require('../../scripts/live-plan');
// With CROSS-1-P in the tree a card without evidence reads its known rows, so no card shows a dash and every figure is the one by hand.
const NO_DASH = require('node:fs').readFileSync(require.resolve('../../public/forecast-card-period.js'), 'utf8').includes('knownRows');

const PAYDAY = '2026-10-09', DAY = '2026-10-22', CARDS = { travelvisa: 9101, mbna: 9102 };
const NOTE = { travelvisa: 'card payment: Travel Visa', mbna: 'card payment: MBNA' };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);
const pay = (amount, day, { card = 'travelvisa', from = 'chequing-a', by = '' } = {}) => [
  { account: from, amount, date: '2026-10-' + day, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: NOTE[card] + by },
  { account: card, amount: -amount, date: '2026-10-' + day, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];

const buy = amount => ({ account: 'travelvisa', amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

async function openSurplus(rows, { payDownOnly, unknown = false, hand } = {}) {
  const w = H.baseWorld(DAY), instant = DAY + 'T18:00:00Z', ids = Object.keys(CARDS);
  w.debts = ids.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false,
    balance: unknown && id === 'travelvisa' ? null : 900, pending: 0, rate: .2, limit: 5000, evidenceDate: DAY, statementCloseDay: 9 }));
  for (const id of ids) w.accounts.push({ id, providerId: CARDS[id], role: 'revolving-credit', collection: 'debts', label: 'Invented card ' + id,
    value: 900, held: true, raw: { credit_limit: 5000 } });
  for (const account of w.accounts) account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: instant };
  w.obligations = [['travelvisa', 160, '2026-10-13'], ['mbna', 50, '2026-10-14']].map(([debtId, amount, date]) => ({ id: 'min-' + debtId,
    label: 'Invented minimum', debtId, effect: 'payment', frequency: 'once', date, amount, payingAccount: 'chequing-a', confidence: 'confirmed' }));
  w.transactions = [{ date: PAYDAY, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }, ...rows].map(lm);
  w.planPatch = p => { p.opening.priorAsOf = PAYDAY; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(PAYDAY), ...(payDownOnly ? { payDownOnly } : {}) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  const input = { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
  const page = await loadStackPage({ data: Live.fromObservation(input).data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const { lines } = view.stackSummary.credit;
  assert.equal(!NO_DASH, lines.some(line => line.deduction.amount == null), 'the world: a card shows a dash');
  assert.equal(lines.find(line => line.id === 'travelvisa').target.newCharges === null, unknown, 'the world: the paid card itself');
  // Balance by hand is the same cash as Surplus here: the pay, less the Budget, less what Bills paid each card beyond the groceries the Budget
  // already holds. With a dash on a card (without the unread-card change) it is withheld.
  assert.equal(view.balanceAfterDeductions, NO_DASH ? hand : null, 'the world: Balance');
  return view.stackSummary.surplus.amount;
}

async function proveExtraOnUnknownCard() {
  const minimum = pay(160, '13'), other = pay(50, '14', { card: 'mbna' });
  for (const [name, rows, hand] of [
    ['the minimums only', [...minimum, ...other], 790],
    ['15 more, in a second payment', [...minimum, ...pay(15, '15'), ...other], 775],
    ['160 twice', [...minimum, ...pay(160, '19'), ...other], 630],
    ['160 on each card', [...minimum, ...pay(160, '13', { card: 'mbna' })], 680],
    ['160 twice on one card and 160 on the other', [...minimum, ...pay(160, '19'), ...pay(160, '13', { card: 'mbna' })], 520],
  ]) {
    assert.equal(await openSurplus(rows, { hand }), hand, name);
    // Pay-down cards already read so; with one card of each kind nothing comes off twice.
    assert.equal(await openSurplus(rows, { payDownOnly: Object.keys(CARDS), hand }), hand, name + ', pay-down cards');
    assert.equal(await openSurplus(rows, { payDownOnly: ['travelvisa'], hand }), hand, name + ', one card of each kind');
  }
  for (const [name, rows, hand] of [
    ['one payment of 175', [...pay(175, '13'), ...other], 775],
    ['160 twice, the second named by amount only', [...minimum, ...pay(160, '19', { by: ' (by amount)' }), ...other], 630],
    ['100 more from the everyday account: nothing more leaves Bills', [...minimum, ...pay(100, '19', { from: 'chequing-b' }), ...other], 790],
    // Repaying groceries the 400 already holds takes nothing off again: 1,400 - 400 - 50 - what was paid beyond them.
    ['250 for 250 of groceries', [buy(250), ...pay(250, '19'), ...other], 950],
    ['the same in two payments', [buy(250), ...minimum, ...pay(90, '19'), ...other], 950],
    ['300 for 250 of groceries', [buy(250), ...minimum, ...pay(140, '19'), ...other], 900],
  ]) assert.equal(await openSurplus(rows, { hand }), hand, name);
  // The paid card itself shows a dash (its balance is missing), so its 160 minimum stays held beside the groceries: low, never high.
  for (const [name, rows, reads, hand] of [
    ['160 twice', [...minimum, ...pay(160, '19'), ...other], 630, 630],
    ['250 for 250 of groceries: the payment takes nothing more', [buy(250), ...pay(250, '19'), ...other], 790, 950],
    ['300 for 250 of groceries: the 50 more', [buy(250), ...minimum, ...pay(140, '19'), ...other], 740, 900],
  ]) {
    assert.equal(await openSurplus(rows, { unknown: true, hand }), NO_DASH ? hand : reads, name + ', the card itself unknown');
    assert.ok(reads <= hand, name + ': never high');
  }
}

module.exports = { proveExtraOnUnknownCard };
if (require.main === module) proveExtraOnUnknownCard().then(() => console.log('PASS extra on a card with unknown charges'))
  .catch(error => { console.error(error); process.exitCode = 1; });
