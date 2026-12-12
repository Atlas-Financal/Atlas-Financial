'use strict';
// #2488: a nearby purchase is not a paid minimum or payment allocation.
// Even a unique candidate cannot turn a cash debit into repayment.
const assert = require('node:assert/strict');
const { account, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const DAY = 5, SEED = 73;
let next = 9700;
const debit = (cents, extra = {}) => ({ id: next++, key: 'bills', when: 2, sync: 2, cents, label: 'Payment, Transfer', payee: 'AB123 TFR-TO C/C', ...extra });
const purchase = (key, cents, extra = {}) => ({ id: next++, key, when: 2, sync: 2, cents, label: 'Household', payee: 'INVENTED SHOP', pending: true, ...extra });
async function read(rows, twin = false) {
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when }));
  const events = [{ start: 2, rows, entries }];
  const input = world(SEED, DAY, events);
  const own = input.data.plan.obligations.find(row => row.id === 'sim-card-minimum');
  own.amount = 20;
  // A second card can have the same minimum. Neither amount is evidence of a destination.
  if (twin) input.data.plan.obligations.push({ ...JSON.parse(JSON.stringify(own)), id: 'sim-second-minimum', debtId: account.second });
  const { data, qualified } = await observation(SEED, DAY, events, undefined, input);
  assert.ok(qualified, 'invented ledger qualifies');
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const lines = view.stackSummary.credit.lines;
  const paid = id => { const line = lines.find(row => row.id === id); return line ? [line.paidBack.amount, line.paidBack.trust] : null; };
  return { card: paid(account.card), second: paid(account.second), view };
}
async function proveNearPurchaseDebit() {
  const none = await read([purchase('card', 4000)]);
  assert.equal(none.card[0], 0, 'control: a pending purchase alone is not a payment');
  for (const cents of [4000, 4200, 4500, 4501, 3999]) {
    const r = await read([purchase('card', 4000), debit(cents)]);
    assert.deepEqual([r.card[0], r.second?.[0]], [0, 0], 'purchase timing and rounding cannot allocate ' + cents);
    assert.equal(r.view.stackSummary.credit.lines.find(l => l.id === account.card).minimumCovered.value, false);
    assert.deepEqual(Array.from(r.view.stackSummary.credit.unconfirmedPayments, d => d.amount), [cents / 100]);
  }

  // Grok's #2488 example. All feeds in this world are current. A purchase
  // of 37.40 and a transfer of 38 two days later prove neither repayment
  // nor spending room. Only the posted cash moves, once per debit.
  const paidAtShop = purchase('card', 3740, { pending: false });
  const sent = debit(3800, { when: 4, sync: 4 });
  const before = await read([paidAtShop]);
  const centsOf = n => Math.round(n * 100);
  for (const extra of [[], [debit(3800, { when: 4, sync: 4 })]]) {
    const now = await read([paidAtShop, sent, ...extra]);
    assert.deepEqual([now.card[0], now.second[0]], [0, 0], 'one purchase can never chain into two payments');
    assert.equal(now.view.stackSummary.credit.unconfirmedPayments.length, 1 + extra.length);
    assert.equal(centsOf(now.view.billsAccountPeriodBalance.amount),
      centsOf(before.view.billsAccountPeriodBalance.amount) - (1 + extra.length) * 3800);
    assert.equal(centsOf(now.view.fromTodayFunding.availableNow),
      centsOf(before.view.fromTodayFunding.availableNow) - (1 + extra.length) * 3800);
    assert.equal(now.view.stackSummary.surplus.amount, before.view.stackSummary.surplus.amount);
  }
  const receipt = { id: next++, key: 'second', when: 5, sync: 5, cents: -3800,
    label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU' };
  const matched = await read([paidAtShop, sent, receipt]);
  assert.deepEqual([matched.card[0], matched.second[0]], [0, 38], 'only the receiving card gets the payment');
  const assigned = await read([paidAtShop, { ...sent, notes: 'card payment: Travel Visa' }]);
  assert.deepEqual([assigned.card[0], assigned.second[0]], [38, 0], 'the independent ledger assignment wins');
  // A later purchase cannot establish the receipt either.
  const nextDay = await read([purchase('card', 4000, { when: 3, sync: 3 }), debit(4200)]);
  assert.equal(nextDay.card[0], 0, 'a purchase on the next day is not the same day');
  // Two candidate cards, two purchases on one card, two debits for one purchase: nothing.
  const twoCards = await read([purchase('card', 4000), purchase('second', 4100), debit(4200)]);
  assert.deepEqual([twoCards.card[0], twoCards.second[0]], [0, 0], 'two candidate cards count toward nothing');
  const twoPurchases = await read([purchase('card', 4000), purchase('card', 4100), debit(4200)]);
  assert.equal(twoPurchases.card[0], 0, 'two purchases on one card count toward nothing');
  const twoDebits = await read([purchase('card', 4000), debit(4200), debit(4300)]);
  assert.equal(twoDebits.card[0], 0, 'two debits for one purchase count toward nothing');
  // A ledger note always wins: the note names the first card, so a near purchase on the second does not attract it.
  const noted = await read([purchase('second', 4000), debit(4200, { notes: 'card payment: Travel Visa' })]);
  assert.deepEqual([noted.card[0], noted.second[0]], [42, 0], 'a note naming one card wins over a near purchase on another');
  // Exact-fit tie: the debit equals the first card's $20 minimum, and a pending purchase $2 below it sits on the second card.
  // Two candidates count toward nothing, so neither the minimum nor the purchase attracts it. Two matching clues still cannot prove a destination.
  const tie = await read([purchase('second', 1800), debit(2000)]);
  assert.deepEqual([tie.card[0], tie.second[0]], [0, 0], 'a minimum fit and a near purchase on different cards tie: nothing');
  const agree = await read([purchase('card', 1800), debit(2000)]);
  assert.deepEqual([agree.card[0], agree.second[0]], [0, 0], 'the minimum and near purchase agree but cannot settle the card');
  // A debit that fits two cards' minimums, beside a near purchase on the first: the minimums make it two candidates, so it
  // counts toward nothing rather than being settled on the purchase's card.
  const twoMinimums = await read([purchase('card', 1800), debit(2000)], true);
  assert.deepEqual([twoMinimums.card[0], twoMinimums.second[0]], [0, 0], 'two minimum fits and a near purchase: nothing');
  // Grok Bot's guards (#2230): the purchase must be a live pending purchase.
  // 1. A released authorization hold (the pending credit of equal and opposite amount) is no purchase; the hold alone is also insufficient.
  const held = await read([purchase('card', 4000), debit(4200)]);
  assert.equal(held.card[0], 0, 'an unreleased pending purchase is not repayment evidence');
  const released = await read([purchase('card', 4000), purchase('card', -4000, { payee: 'INVENTED SHOP RELEASE' }), debit(4200)]);
  assert.equal(released.card[0], 0, 'a released hold is not a purchase: the debit counts toward nothing');
  // 2. A fuel pre-authorization is never a candidate (#1711).
  const fuel = await read([purchase('card', 4000, { label: 'Fuel', payee: 'INVENTED FUEL BAR' }), debit(4200)]);
  assert.equal(fuel.card[0], 0, 'a fuel pre-authorization attracts nothing');
  // 3. An e-transfer description rules the debit out, even beside a near purchase (#1982).
  const etransfer = await read([purchase('card', 4000), debit(4200, { payee: 'INTERAC E-TRANSFER SENT' })]);
  assert.equal(etransfer.card[0], 0, 'an e-transfer debit is never placed by a near purchase');
  // A posted purchase also cannot identify a payment.
  const posted = await read([purchase('card', 4000, { pending: false }), debit(4200)]);
  assert.equal(posted.card[0], 0, 'a purchase that is no longer pending no longer attracts the debit');
}
module.exports = { proveNearPurchaseDebit };
