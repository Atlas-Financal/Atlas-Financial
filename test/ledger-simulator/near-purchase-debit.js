'use strict';
// #1967, owner decision (Dale, 2026-12-01; "yes" recorded on #821 2026-12-06): an unnoted Bills debit categorised as a card
// payment counts toward exactly one card when, on the SAME DAY, exactly one card shows exactly one PENDING purchase that is
// between $0 and $5 less than the debit, both ends inclusive (a household member rounding up a payment that backfills a recent
// purchase); estimated at most. Two candidate cards, two purchases on one card, two debits for one purchase, or an exact-fit
// tie with another card's minimum count toward nothing; a ledger note always wins. Invented ledger through the real Stack
// shell; expectations written by hand from the rule. The tolerance (NEAR_PURCHASE_TOLERANCE_CENTS = 500) and the same-day
// window are named in public/forecast-card-period.js and tested at their edges here.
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
  // A second card with the same $20 minimum: a $20 debit then fits two lines' minimums and rule 2 names neither.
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
  // The purchase is 4000 cents. Debit minus purchase: 0 and 500 count (inclusive); 501 does not.
  for (const [label, cents, counted] of [['equal to the purchase', 4000, true], ['$2 more', 4200, true], ['exactly $5 more', 4500, true],
    ['$5.01 more', 4501, false], ['less than the purchase', 3999, false]]) {
    const r = await read([purchase('card', 4000), debit(cents)]);
    // Amendment 3.1-3 and 3.2: an unidentified payment appears on no card; Atlas infers no destination from an
    // amount or a date (D5: L15 beats the old OD-044 pairing). Even a fitting debit counts toward nothing here.
    assert.deepEqual([r.card[0], r.second && r.second[0]], [0, 0], label + (counted ? ' (old #1967 near fit)' : '') + ': counts toward nothing');
    assert.equal(r.card[1], 'estimated', label + ': the zero is never stronger than estimated');
  }
  // Same day only.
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
  // Two candidates count toward nothing, so neither the minimum nor the purchase attracts it. Control: with the purchase on
  // the first card both readings name the same card and it counts there.
  const tie = await read([purchase('second', 1800), debit(2000)]);
  assert.deepEqual([tie.card[0], tie.second[0]], [0, 0], 'a minimum fit and a near purchase on different cards tie: nothing');
  const agree = await read([purchase('card', 1800), debit(2000)]);
  // 3.1-3 / D5: amount agreement with the minimum and a near purchase still names no card, so it counts toward nothing.
  assert.deepEqual([agree.card[0], agree.second[0]], [0, 0], 'the minimum and the near purchase agreeing on one card still count toward nothing (no inference from amounts)');
  // A debit that fits two cards' minimums, beside a near purchase on the first: the minimums make it two candidates, so it
  // counts toward nothing rather than being settled on the purchase's card.
  const twoMinimums = await read([purchase('card', 1800), debit(2000)], true);
  assert.deepEqual([twoMinimums.card[0], twoMinimums.second[0]], [0, 0], 'two minimum fits and a near purchase: nothing');
  // Grok Bot's guards (#2230): the purchase must be a live pending purchase.
  // 1. A released authorization hold (the pending credit of equal and opposite amount) is no purchase; control: the hold alone counts.
  const held = await read([purchase('card', 4000), debit(4200)]);
  // 3.1-3 / D5: even an unreleased pending purchase no longer attracts the debit; the positive control is the noted case above.
  assert.equal(held.card[0], 0, 'the unreleased pending purchase no longer attracts the debit (no inference from amounts)');
  const released = await read([purchase('card', 4000), purchase('card', -4000, { payee: 'INVENTED SHOP RELEASE' }), debit(4200)]);
  assert.equal(released.card[0], 0, 'a released hold is not a purchase: the debit counts toward nothing');
  // 2. A fuel pre-authorization is never a candidate (#1711).
  const fuel = await read([purchase('card', 4000, { label: 'Fuel', payee: 'INVENTED FUEL BAR' }), debit(4200)]);
  assert.equal(fuel.card[0], 0, 'a fuel pre-authorization attracts nothing');
  // 3. An e-transfer description rules the debit out, even beside a near purchase (#1982).
  const etransfer = await read([purchase('card', 4000), debit(4200, { payee: 'INTERAC E-TRANSFER SENT' })]);
  assert.equal(etransfer.card[0], 0, 'an e-transfer debit is never placed by a near purchase');
  // 4. When the pending purchase is no longer pending (posted) the inference drops.
  const posted = await read([purchase('card', 4000, { pending: false }), debit(4200)]);
  assert.equal(posted.card[0], 0, 'a purchase that is no longer pending no longer attracts the debit');
}
module.exports = { proveNearPurchaseDebit };
