'use strict';

// #2447 (Dot's FINISH, #2307 7630296642). A refund the card purchase matching has fully applied to its ONE proved original on the SAME card lowers
// that card's Spent once, is never Paid, and no longer withholds an otherwise provable repayment line (Paid back, Still to pay back). Every other
// credit (not linked, over the cap, ambiguous, pending, foreign currency, other card, original outside the window) stays
// on its existing To confirm path. Invented observer -> Forecast -> served Credit line; the only difference between worlds is the one refund row.
// Hand arithmetic: purchase 100 less refund 20 is Spent 80; Paid 50 (a Bills debit and the card's receipt); Net 50 - 80 = -30; Still to pay back 80 - 50 = 30.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { world: aggregateWorld, RULE } = loadWithInventedIdentity('card-coverage-aggregate-world');
const { loadStackPage } = require('../lib/budget-page-harness');

const BASIS = 'card-credit-purpose-unconfirmed';
const world = (rows, opts) => {
  const w = aggregateWorld(rows, opts);
  // A group parent is a summary, not another bank-side movement.
  const parent = w.payload.transactions.find(tx => tx.id === 991000);
  if (parent) w.payload.accounts.find(account => account.id === parent.account_id).balance -= parent.amount;
  return w;
};
// The ledger's native group: a parent carrying the net, the original purchase and the refund inside it.
const group = ({ original = 100, refund = 20, account = 'card', originalAccount = account, date = null, originalExtra = {}, refundExtra = {}, refundDate = null } = {}) => [
  [account, original - refund, null, 'purchase', { id: 991000, is_group_parent: true }],
  [originalAccount, original, date, 'purchase', { id: 991001, group_parent_id: 991000, ...originalExtra }],
  [account, -refund, refundDate, 'refund', { id: 991002, group_parent_id: 991000, ...refundExtra }],
];
const cashLeg = (amount, extra = {}) => ['bills', amount, null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', ...extra }];
const payment = amount => [cashLeg(amount, { notes: 'card payment: Travel Visa ...9999' }),
  ['card', -amount, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }]];
const peer = ['card2', 30, null, 'purchase'];

function observe(members, opening) {
  const input = world(members, { twoCards: true, ...(opening ? { windowStart: '2026-09-01', policy: { rule: RULE,
    opening: { asOf: '2026-09-18', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: opening } } } : {}) });
  input.payload.accounts.forEach(account => { account.last_fetch = input.asOf + 'T17:00:00Z'; });
  const { data } = Live.fromObservation(input);
  const overlay = data.liveOverlay;
  return { data, input, overlay };
}
function linesOf(advice) {
  return advice.payPeriodViews.find(p => p.role === 'active').stackSummary.credit.lines;
}
function read(members, opening) {
  const { data, input, overlay } = observe(members, opening);
  const advice = F.recommend(data.plan, input.asOf, { debts: data.debts, currentPeriodActuals: overlay.currentPeriodActuals,
    cardPeriodBalanceEvidence: overlay.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: overlay.overlays } });
  return { data, lines: linesOf(advice), advice };
}
const fig = x => (x && x.amount != null ? [x.amount, x.trust] : null);
const view = line => ({ spent: fig(line.spent), paid: fig(line.paid), net: fig(line.net), paidBack: fig(line.paidBack), still: fig(line.stillToPayBack) });
const card = (r, id) => r.lines.find(l => l.id === id);
const withheld = (r, why) => {
  const line = card(r, 'travelvisa');
  assert.equal(line.spent.amount, null, why + ': Spent stays withheld');
  assert.ok(line.spent.reasons.includes(BASIS), why + ': on the existing credit-purpose path');
};

async function proveLinkedCardRefundLowersSpent() {
  // 0. Control: the purchase and its payment, no refund.
  const control = read([peer, ['card', 100, null, 'purchase'], ...payment(50)]);
  assert.deepEqual(view(card(control, 'travelvisa')), { spent: [100, 'calculated'], paid: [50, 'calculated'], net: [-50, 'calculated'],
    paidBack: [50, 'calculated'], still: [50, 'calculated'] });

  // 1. The same purchase with a refund of 20 the ledger grouped with it: Spent 80 once, Paid unchanged, repayment line provable again.
  const linked = read([peer, ...group(), ...payment(50)]);
  const line = card(linked, 'travelvisa');
  assert.deepEqual(view(line), { spent: [80, 'calculated'], paid: [50, 'calculated'], net: [-30, 'calculated'],
    paidBack: [50, 'calculated'], still: [30, 'calculated'] }, 'a linked refund lowers Spent once and never counts as Paid');
  assert.ok(!line.spent.reasons.includes(BASIS) && !line.net.reasons.includes(BASIS));
  // The peer card is unchanged by the other card's refund.
  assert.deepEqual(view(card(linked, 'mbna')), view(card(control, 'mbna')), 'the peer card does not move');
  // No refund and no payment: Spent and Net still publish.
  const alone = read([peer, ...group()]);
  assert.deepEqual([fig(card(alone, 'travelvisa').spent), fig(card(alone, 'travelvisa').net)], [[80, 'calculated'], [-80, 'calculated']]);

  // 2. Served: the real Budget page reads the same Credit line.
  const { data } = observe([peer, ...group(), ...payment(50)]);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const served = linesOf(page.context().recommendation).find(l => l.id === 'travelvisa');
  assert.deepEqual(view(served), view(line), 'served: identical to the engine read');

  // 3. Every other credit stays on the existing path (Spent withheld, the credit-purpose reason).
  // (A refund and the payment that settles its original in the same period still apply in coverage's own order, so that refund is a linked one.)
  const unlinked = read([peer, ['card', 100, null, 'purchase'], ['card', -20, null, 'refund'], ...payment(50)]);
  withheld(unlinked, 'an unlinked refund');
  withheld(read([peer, ...group({ refund: 120 }), ...payment(50)]), 'a refund over the cap');
  withheld(read([peer, ...group({ originalAccount: 'card2' }), ...payment(50)]), 'an original on another card');
  withheld(read([peer, ...group({ originalExtra: { is_pending: true } }), ...payment(50)]), 'a pending original');
  // A refund still pending lowers nothing yet and hides no proved purchase (amendment 3.3 item 2: ignored until identified).
  // By hand: Spent 100, Net 50 - 100 = -50, Still to pay back 100 - 50 = 50, as without the refund.
  const waiting = card(read([peer, ...group({ refundExtra: { is_pending: true } }), ...payment(50)]), 'travelvisa');
  assert.deepEqual([waiting.spent.amount, waiting.paidBack.amount, waiting.stillToPayBack.amount], [100, 50, 50], 'a pending refund lowers nothing yet');
  const ambiguous = read([peer, ...group(), ['card', 11, null, 'purchase', { id: 991003, group_parent_id: 991000 }], ...payment(50)]);
  assert.notDeepEqual(fig(card(ambiguous, 'travelvisa').spent), [91, 'calculated'], 'two originals in one group prove nothing');
  withheld(read([peer, ...group({ date: '2026-09-10' }), ...payment(50)]), 'an original before this window');
  // An original the card's opening carries from BEFORE this window: coverage still applies the refund to it (refunded 20, remaining 80), but
  // Spent must not take a refund of a purchase it never counted (it would read -20). The original-in-window check keeps it withheld.
  const early = [peer, ...group({ date: '2026-09-10' })];
  const earlyOriginal = observe(early).overlay.currentPeriodActuals.transactions.find(t => t.amount === 100 && t.date === '2026-09-10');
  const carried = read(early, [{ ref: earlyOriginal.coverageRef, accountId: 'travelvisa', date: '2026-09-10', amount: 100, covered: 0, categoryLabel: 'Groceries' }]);
  assert.deepEqual(Array.from(carried.advice.cardPurchaseCoverage.purchases, row => [row.amount, row.refunded, row.remaining]).sort((a, b) => a[0] - b[0]),
    [[30, 0, 30], [100, 20, 80]], 'coverage applies the refund to the carried original');
  withheld(carried, 'a refund of an original carried from before the window');
  // The foreign-currency original keeps the existing guard.
  assert.notDeepEqual(fig(card(read([peer, ...group({ originalExtra: { currency: 'usd' } }), ...payment(50)]), 'travelvisa').spent), [80, 'calculated'], 'a foreign original proves nothing');

  // 4. The coverage cap is untouched: the same grouped refund still reduces the purchase by 20 and nothing more.
  const coverage = alone.advice.cardPurchaseCoverage;
  assert.deepEqual(Array.from(coverage.purchases, row => [row.amount, row.refunded, row.remaining]).sort((a, b) => a[0] - b[0]),
    [[30, 0, 30], [100, 20, 80]], 'purchase coverage is as before');
}

module.exports = { proveLinkedCardRefundLowersSpent };
if (require.main === module) {
  proveLinkedCardRefundLowersSpent().then(() => console.log('PASS linked card refund lowers spent'), e => { console.error(e); process.exit(1); });
}
