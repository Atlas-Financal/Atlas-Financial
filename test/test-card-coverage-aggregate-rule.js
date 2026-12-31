'use strict';
// Owner rule (Dale 2026-11-04, #787 6641053911): card purchase coverage is
// aggregate per card per pay period. Invented numbers only. Each expected
// figure below is written from the rule by hand, not read back from Forecast.
// World (test/fixtures/card-coverage-aggregate-world.js): payday anchor
// 2026-09-18, Bills 500, card debt 400, groceries allowance 150, a 25 card
// minimum due on the as-of.
const assert = require('node:assert/strict');
const { world: aggregateWorld, run } = require('./fixtures/card-coverage-aggregate-world');
const world = (rows, opts) => {
  const w = aggregateWorld(rows, opts);
  // A group parent is a summary, not another bank-side movement.
  const parent = w.payload.transactions.find(tx => tx.id === 991000);
  if (parent) w.payload.accounts.find(account => account.id === parent.account_id).balance -= parent.amount;
  return w;
};
const provedRefund = (original, refund) => [
  ['card', original - refund, null, 'purchase', { id: 991000, is_group_parent: true }],
  ['card', original, null, 'purchase', { id: 991001, group_parent_id: 991000 }],
  ['card', -refund, null, 'refund', { id: 991002, group_parent_id: 991000 }],
];
// Amendment 3.6(b): while the debit could have paid this card, "nothing paid back" is unproved: the engine says unknown, not 0.
const paidBackUnproved = (state, id, why) => {
  const paid = state.period.stackSummary.credit.lines.find(l => l.id === id).paidBack;
  assert.deepEqual([paid.amount, paid.trust], [null, 'unavailable'], why);
  assert.ok(paid.reasons.includes('repayment-zero-unproved'), why + ': ' + JSON.stringify(paid.reasons));
};
const ready = (state, reserve, why) => {
  assert.equal(state.coverage.status, 'ready', why + ': ' + JSON.stringify(state.coverage.issues));
  assert.equal(state.coverage.reservedCash, reserve, why + ': reserve');
};
const withheld = (state, code, why) => {
  assert.equal(state.coverage.status, 'unavailable', why);
  assert.equal(state.coverage.reservedCash, null, why);
  if (code) assert(state.coverage.issues.some(i => i.code === code), why + ': ' + JSON.stringify(state.coverage.issues));
  assert.equal(state.period.fromTodayFunding.availableNow, null, why + ': no usable cash claim');
};
// Never blank (owner rule): new activity on a pay-down-only card is that one card's problem. The coverage stays ready and its
// reserve still publishes (the row is held in it, as before); only that card is listed To confirm.
const cardScoped = (state, card, code, why, periods = ['2026-09-18'], carried = false) => {
  assert.equal(state.coverage.status, 'ready', why + ': not withheld as a whole: ' + JSON.stringify(state.coverage.issues));
  assert.deepEqual(state.coverage.issues, [], why + ': no whole-coverage issue');
  assert.deepEqual(state.coverage.unconfirmedCards, [{ cardId: card, codes: [code], periods, carried }], why);
  assert.notEqual(state.coverage.reservedCash, null, why + ': the reserve publishes');
  assert.notEqual(state.period.fromTodayFunding.availableNow, null, why + ': a usable cash claim');
};
// Available now = Bills cash - 25 minimum - remaining groceries - uncovered reserve.
const available = (state, value, why) => assert.equal(state.period.fromTodayFunding.availableNow, value, why);

// Owner amendment (lead, #787, amends 6641053911): per card and period the
// required inflow is the minimum due in the period plus net new purchases.
// Payments apply to (1) the minimum occurrence, (2) purchases, (3) existing
// debt. The card ledger publishes "minimum covered by payment X"; every Bills
// consumer reads that fact from one holder (Astra A4), so a covered minimum is
// deducted once, by the posted payment itself.
// Amendment 3.8 (one card, one hold): for one card and period the hold is the larger of the two, never both, so the
// same posted dollars that meet the minimum also repay the purchases.

// REPORT 6 Part B: a category match alone never releases purchase coverage.
{
  const purchase = ['card', 100, null, 'purchase'];
  const credit = extra => ['card', -60, null, 'refund', extra];
  const posted = run(world([purchase, credit({})]));
  const direct = require('../public/forecast').visaPaymentReconciliation(posted.packet.transactions, {
    plan: posted.observed.data.plan, asOf: posted.packet.observationAsOf, packet: posted.packet, debts: posted.observed.data.debts });
  for (const coverage of [posted.coverage, direct]) {
    assert.equal(coverage.reservedCash, 100, 'standalone credit leaves the whole purchase reserved');
    assert.deepEqual([coverage.status, coverage.trust, coverage.estimateBasis, coverage.purchases[0].refunded],
      ['ready', 'estimated', 'card-credit-purpose-unconfirmed', 0]);
    assert.equal(coverage.toConfirm[0].amount, 60);
  }
  withheld(run(world([purchase, credit({ is_pending: true, payee: 'Another Store', original_name: 'ANOTHER STORE' })])), 'coverage-payment-or-credit-purpose-unconfirmed',
    'a standalone pending credit withholds coverage');
  // RE-POINT (#1706): the purchase's own shop says what the credit is. While pending it gives nothing back: 500 - 25 - 100 - 50 groceries = 325, as without it.
  const waiting = run(world([purchase, credit({ is_pending: true })]));
  ready(waiting, 100, 'a pending return from the same shop leaves the whole purchase reserved');
  available(waiting, 325, 'a pending return from the same shop moves nothing yet');
  const linked = run(world([purchase, credit({ is_group_parent: true })]));
  ready(linked, 100, 'an unproved parent-only group credit does not release reserve');
  assert.equal(linked.coverage.purchases[0].refunded, 0);
  assert.equal(linked.period.householdBudget[0].spent, 100, 'parent-only net does not reduce Budget spend');
  const proved = run(world(provedRefund(100, 60)));
  ready(proved, 40, 'proved original and refund children');
  assert.equal(proved.period.householdBudget[0].spent, 40, 'proved refund reduces Budget spend once');
  const linkedSpent = linked.period.stackSummary.credit.lines.find(l => l.id === 'travelvisa').spent;
  assert.equal(linkedSpent.amount, null);
  assert.ok(linkedSpent.reasons.includes('parent-coverage-unqualified'));
  const pendingLinked = run(world([purchase, credit({ is_group_parent: true, is_pending: true })]));
  // #2457 (Dot's FINISH, #2307 7614230265): an unproved pending group credit takes the same unresolved-purpose path as the identical standalone
  // pending credit above: coverage withheld, nothing refunded, no reserve released. (Before, it was ready with 100 reserved.)
  withheld(pendingLinked, 'coverage-payment-or-credit-purpose-unconfirmed', 'an unproved pending group credit withholds exactly like a standalone one');
}
// 0. Minimum first.
{
  const none = run(world([['card', 80, null, 'purchase']]));
  ready(none, 80, 'no payment');
  assert.deepEqual(none.coverage.minimumCoverage.map(m => [m.obligationId, m.due, m.covered, m.status]),
    [['travel', 25, 0, 'to-confirm']]);
  const short = run(world([['card', 80, null, 'purchase'], ['bills', 20, null, 'cash'], ['card', -20, null, 'credit']]));
  ready(short, 60, 'payment below the minimum also repays 20 of the 80 (3.8)');
  assert.deepEqual(short.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[20, 'partial']]);
  assert.equal(short.coverage.payments[0].minimumPayment, 20);
  assert.equal(short.coverage.payments[0].backfill, 0);
  const exact = run(world([['card', 80, null, 'purchase'], ['bills', 25, null, 'cash'], ['card', -25, null, 'credit']]));
  ready(exact, 55, 'payment equal to the minimum also repays 25 of the 80 (3.8)');
  assert.deepEqual(exact.coverage.minimumCoverage.map(m => [m.covered, m.status, m.paymentIds]),
    [[25, 'covered-by-payment', ['coverage-payment-1']]], 'the minimum is covered by payment 1');
  const over = run(world([['card', 80, null, 'purchase'], ['bills', 50, null, 'cash'], ['card', -50, null, 'credit']]));
  ready(over, 30, 'the whole payment repays purchases, its first 25 meeting the minimum too (3.8)');
  assert.deepEqual([over.coverage.payments[0].minimumPayment, over.coverage.payments[0].backfill,
    over.coverage.payments[0].cardPayment], [25, 25, 0]);
  // Two payments: the first pays the minimum, the second only purchases.
  const two = run(world([['card', 80, null, 'purchase'], ['bills', 10, '2026-09-18', 'cash'], ['card', -10, '2026-09-18', 'credit'],
    ['bills', 40, null, 'cash'], ['card', -40, null, 'credit']]));
  ready(two, 30, 'minimum fills across payments in date order; both repay purchases (3.8)');
  assert.deepEqual(two.coverage.payments.map(p => [p.minimumPayment, p.backfill]), [[10, 0], [15, 25]]);
}
// 1. Payments equal to minimum plus purchases: everything covered.
{
  const s = run(world([['card', 80, null, 'purchase'], ['bills', 105, null, 'cash'], ['card', -105, null, 'credit']]));
  ready(s, 0, 'equal payment');
  assert.equal(s.coverage.payments.length, 1);
  assert.deepEqual([s.coverage.payments[0].minimumPayment, s.coverage.payments[0].backfill, s.coverage.payments[0].cardPayment], [25, 80, 0]);
  assert.equal(s.coverage.payments[0].satisfiesMinimum, false, 'the ledger never sets the bill row itself');
  assert.equal(s.period.householdBudget[0].spent, 80, 'the purchase counts once in its category');
  assert.equal(s.period.liveCurrentBalance, 395, 'observed Bills stock, no replay');
  assert.equal(s.observed.data.debts[0].balance, 375, 'observed card debt stock, no replay');
  available(s, 395 - 0 - 70 - 0, 'equal payment: the covered minimum is not deducted again (A4; main 300)');
}
// 2. Payments above: the excess pays existing card debt.
{
  const s = run(world([['card', 80, null, 'purchase'], ['bills', 125, null, 'cash'], ['card', -125, null, 'credit']]));
  ready(s, 0, 'payment above');
  assert.deepEqual([s.coverage.payments[0].minimumPayment, s.coverage.payments[0].backfill, s.coverage.payments[0].cardPayment], [25, 80, 20]);
  assert.equal(s.coverage.payments[0].otherPurpose, 'prior-debt');
  available(s, 375 - 0 - 70, 'payment above: excess is debt repayment, not available cash; covered minimum once (A4; main 280)');
}
// 3. Payments below: the shortfall stays protected and carries forward.
{
  const s = run(world([['card', 80, null, 'purchase'], ['bills', 55, null, 'cash'], ['card', -55, null, 'credit']]));
  ready(s, 25, 'payment below');
  // 350 by amendment 3.8: this 325 is 25 low, on the cautious side. Known, after the switch.
  available(s, 445 - 0 - 70 - 50, 'payment below: its first 25 covered the minimum (A4; main 300)');
  assert.equal(s.coverage.active.length, 1);
  assert.equal(s.coverage.active[0].remaining, 25);
  const p = s.coverage.periods.find(row => row.start === '2026-09-18');
  assert.deepEqual([p.minimumDue, p.minimumCovered, p.purchases, p.payments, p.uncoveredCarried], [25, 25, 80, 55, 25]);
  const base = [['card', 80, '2026-09-20', 'purchase'], ['bills', 55, '2026-09-20', 'cash'], ['card', -55, '2026-09-20', 'credit']];
  const carry = run(world(base, { asOf: '2026-10-04', minimumDate: '2026-09-20' }));
  ready(carry, 25, 'shortfall carries into the next period');
  assert.equal(carry.coverage.earlierPeriods.remaining, 25, 'published as an earlier-period carry');
  const later = run(world([...base, ['bills', 50, '2026-10-03', 'cash'], ['card', -50, '2026-10-03', 'credit']],
    { asOf: '2026-10-04', minimumDate: '2026-09-20' }));
  ready(later, 0, 'later payment covers the carry');
  assert.equal(later.coverage.payments[1].backfill, 25);
}
// 4. A refund reduces the period's purchases.
{
  ready(run(world(provedRefund(80, 12))), 68, 'refund');
  const paid = run(world([...provedRefund(80, 12),
    ['bills', 93, null, 'cash'], ['card', -93, null, 'credit']]));
  ready(paid, 0, 'minimum plus purchases net of the refund covers them');
  assert.equal(paid.coverage.payments[0].cardPayment, 0);
}
// 5. A pending purchase stays pending: reserved, and a payment cannot cover it until it posts.
{
  const s = run(world([['card', 80, null, 'purchase', { is_pending: true }], ['bills', 105, null, 'cash'],
    ['card', -105, null, 'credit']]));
  ready(s, 80, 'pending purchase stays reserved');
  assert.deepEqual([s.coverage.payments[0].minimumPayment, s.coverage.payments[0].backfill, s.coverage.payments[0].cardPayment], [25, 0, 80]);
  const pendingPay = run(world([['card', 80, null, 'purchase'], ['bills', 105, null, 'cash', { is_pending: true }],
    ['card', -105, null, 'credit', { is_pending: true }]]));
  ready(pendingPay, 80, 'pending payment counts only once posted');
  assert.equal(pendingPay.coverage.minimumCoverage[0].status, 'to-confirm');
}
// 6. Unknown direction or account withholds; nothing is inferred from amount alone.
{
  // Lead dispatch 2026-11-18 (Dale, stop 2): a posted card payment credit
  // with no household cash leg near it counts toward no card; the purchase
  // stays reserved and the credit is To confirm
  // (test/test-card-payment-source-estimate.js holds the full proof).
  {
    const s = run(world([['card', 80, null, 'purchase'], ['card', -80, null, 'credit']]));
    const why = 'card credit with no household cash leg';
    assert.equal(s.coverage.status, 'ready', why + ': published');
    assert.equal(s.coverage.estimateBasis, 'card-payment-source-unconfirmed', why + ': its basis');
    assert.equal(s.coverage.reservedCash, 80, why + ': the purchase stays reserved');
    assert.equal(s.coverage.toConfirm.length, 1, why + ': one To-confirm row');
  }
  // Lead dispatch 2026-11-18 (Dale): a Bills or Savings payment debit with no
  // card leg no longer withholds. It is applied to no card (the purchase stays
  // reserved), coverage is an estimate, and the payment is listed To confirm.
  // test/test-card-payment-destination-estimate.js holds the full proof.
  for (const [account, why, opts] of [['bills', 'cash payment with no card leg', {}],
    ['savings', 'Savings payment with no card leg', { savingsOpening: 1000 }]]) {
    const s = run(world([['card', 80, null, 'purchase'], [account, 80, null, 'cash']], opts));
    assert.equal(s.coverage.status, 'ready', why + ': published');
    assert.equal(s.coverage.trust, 'estimated', why + ': an estimate');
    assert.equal(s.coverage.reservedCash, 80, why + ': the purchase stays reserved');
    assert.equal(s.coverage.toConfirm.length, 1, why + ': one To-confirm row');
  }
  // Unequal cents never pair: the debit and the credit are each To confirm
  // and count toward no card, so the purchase stays reserved.
  {
    const s = run(world([['card', 80, null, 'purchase'], ['bills', 80, null, 'cash'], ['card', -79.99, null, 'credit']]));
    const why = 'unequal cents never pair';
    assert.equal(s.coverage.status, 'ready', why + ': published');
    assert.equal(s.coverage.estimateBasis, 'card-coverage-rows-unconfirmed', why + ': both kinds');
    assert.equal(s.coverage.reservedCash, 80, why + ': the purchase stays reserved');
    assert.equal(s.coverage.payments.filter(p => p.status === 'reconciled').length, 0, why + ': never paired');
    assert.equal(s.coverage.toConfirm.length, 2, why + ': two To-confirm rows');
  }
  withheld(run(world([['card', 80, null, 'purchase'], ['bills', 80, '2026-09-18', 'cash'], ['bills', 80, '2026-09-19', 'cash'],
    ['card', -80, null, 'credit']])), 'coverage-payment-pair-ambiguous', 'two candidate cash legs');
  // Since the lead's 2026-11-18 dispatch (Dale, stop 2) a posted one is
  // counted as neither payment nor refund: the purchase stays reserved.
  {
    const s = run(world([['card', 80, null, 'purchase'], ['card', -5, null, 'refund', { category_name: 'Transfer', payee: 'Invented' }]]));
    const why = 'an unexplained card credit is not a refund';
    assert.equal(s.coverage.status, 'ready', why + ': published');
    assert.equal(s.coverage.trust, 'estimated', why + ': an estimate');
    assert.equal(s.coverage.estimateBasis, 'card-credit-purpose-unconfirmed', why + ': its basis');
    assert.equal(s.coverage.reservedCash, 80, why + ': the purchase stays reserved');
    assert.equal(s.coverage.toConfirm.length, 1, why + ': one To-confirm row');
  }
}
// 6a. Owner rule (Dale, via the lead): money onto the card counts whatever
// household account it comes from. A Savings→card payment is a coverage
// inflow. Conservation: Savings is down 105, card debt is down 105 and Bills cash
// is untouched.
// Without a note nothing says which card the 105 was for, and only a Bills debit can
// be inferred (OD-044; D295): it pays no minimum and repays no purchase. Bills period
// end = 500 - 25 (the minimum) - 150 = 325; 325 - 105 paid from Savings = 220.
// Manual 3.6 and 18.1-18.2: Savings repays only a goal-tagged purchase, so the untagged 80 stays reserved and Bills keeps
// its whole 150.
{
  const s = run(world([['card', 80, null, 'purchase'], ['savings', 105, null, 'cash'], ['card', -105, null, 'credit']],
    { savingsOpening: 1000 }));
  ready(s, 80, 'a Savings payment repays no untagged purchase');
  assert.deepEqual([s.coverage.payments[0].minimumPayment, s.coverage.payments[0].backfill, s.coverage.payments[0].cardPayment], [0, 0, 105]);
  assert.equal(s.period.liveCurrentBalance, 500, 'Bills cash is untouched');
  assert.equal(s.observed.data.debts[0].balance, 375, 'card debt is down 105');
  const savings = s.observed.data.plan.startingCash.breakdown.find(row => row.id === 'savings');
  assert.equal(savings.value, 895, 'Savings is observed down 105');
  const bills = s.period.billsAccountPeriodBalance;
  assert.equal(bills.status, 'ready', JSON.stringify(bills.issues));
  assert.equal(bills.household.remaining, 150, 'the untagged 80 still needs Bills cash');
  assert.equal(bills.amount, 325);
  assert.equal(bills.amount - 105, 220, 'the 25 minimum and the untagged 80 are still Bills cash');
  // Without a note the payment is unnamed and the card has no reading that day: money available is withheld (Amendment 3.3, decision 4).
  available(s, null, 'Savings payment without a note: available now is withheld');
  // Short: 50 from Savings covers 50 of the 80 purchase (never the Bills minimum), so 30 stays reserved.
  ready(run(world([['card', 80, null, 'purchase'], ['savings', 50, null, 'cash'], ['card', -50, null, 'credit']],
    { savingsOpening: 1000 })), 80, 'Savings repays no untagged purchase');
}
// 6b. Codex P1 on #849: a card payment from Weekly after a Bills-to-Weekly
// transfer must not release household protection already counted as Weekly
// funding. Lead dispatch U3 (census 11) reconciles it: the payment covers the
// card once.
// Without a note the payment is unnamed, and the card has no reading that day.
// The card's receipt still covers the 80 bought and pays 125 of earlier debt,
// and the 25 minimum is still to leave Bills at period end (295 - 25 - 70 = 200),
// but money available is withheld (Amendment 3.3, decision 4).
// With a note naming the card the same payment also meets the minimum: any account
// may pay one (manual 17.5). Available now = Bills 295 - 70 groceries left = 225,
// and Bills period end is the same.
{
  const rows = notes => [['card', 80, null, 'purchase'],
    ['bills', 205, null, 'cash', { payee: 'AB123 TFR-TO 0000', original_name: 'AB123 TFR-TO 0000', category_name: 'Transfer' }],
    ['weekly', -205, null, 'cash', { payee: 'AB123 TFR-FR 0000', original_name: 'AB123 TFR-FR 0000', category_name: 'Transfer' }],
    ['weekly', 205, null, 'cash', { notes }], ['card', -205, null, 'credit']];
  const s = run(world(rows(null)));
  ready(s, 0, 'a Weekly-funded card payment covers the card once');
  assert.deepEqual([s.coverage.payments[0].minimumPayment, s.coverage.payments[0].backfill, s.coverage.payments[0].cardPayment], [0, 80, 125]);
  available(s, null, 'Weekly payment without a note: available now is withheld');
  assert.equal(s.period.billsAccountPeriodBalance.amount, 200, 'Weekly-funded: Bills period end');
  const named = run(world(rows('card payment: Travel Visa')));
  ready(named, 0, 'a named Weekly payment covers the card once');
  available(named, 225, 'named Weekly payment: available now');
  assert.equal(named.period.billsAccountPeriodBalance.amount, 225, 'named Weekly payment: Bills period end agrees');
}
// 7. A foreign-currency row withholds.
{
  withheld(run(world([['card', 80, null, 'purchase', { currency: 'usd', to_base: 1.4 }]])), null, 'foreign purchase');
  withheld(run(world([['card', 80, null, 'purchase'], ['bills', 80, null, 'cash'], ['card', -80, null, 'credit', { currency: 'usd' }]])),
    null, 'foreign payment');
}
// 8. Two cards: coverage is per card; excess on one card never covers the other.
{
  const s = run(world([['card', 80, null, 'purchase'], ['card2', 40, null, 'purchase'],
    ['bills', 120, null, 'cash'], ['card', -120, null, 'credit']], { twoCards: true }));
  ready(s, 40, 'second card stays uncovered');
  assert.equal(s.coverage.payments[0].cardPayment, 15, 'first card excess (after its minimum) pays its own debt');
  const both = run(world([['card', 80, null, 'purchase'], ['card2', 40, null, 'purchase'],
    ['bills', 105, '2026-09-19', 'cash'], ['card', -105, '2026-09-19', 'credit'],
    ['bills', 40, null, 'cash'], ['card2', -40, null, 'credit']], { twoCards: true }));
  ready(both, 0, 'each card covered by its own payment');
  withheld(run(world([['card', 80, null, 'purchase'], ['card2', 80, null, 'purchase'],
    ['bills', 80, null, 'cash'], ['card', -80, null, 'credit'], ['card2', -80, null, 'credit']], { twoCards: true })),
  'coverage-payment-pair-ambiguous', 'one cash leg cannot pay two cards');
}
// 9. Period boundary: excess in one period never pre-pays the next period.
{
  const s = run(world([['card', 20, '2026-09-25', 'purchase'], ['bills', 100, '2026-09-25', 'cash'],
    ['card', -100, '2026-09-25', 'credit'], ['card', 50, '2026-10-03', 'purchase']], { asOf: '2026-10-04', minimumDate: '2026-09-25' }));
  ready(s, 50, 'next-period purchase is not pre-paid');
  const p1 = s.coverage.periods.find(row => row.start === '2026-09-18');
  const p2 = s.coverage.periods.find(row => row.start === '2026-10-02');
  assert.deepEqual([p1.minimumCovered, p1.purchases, p1.payments, p1.uncoveredCarried], [25, 20, 100, 0]);
  assert.deepEqual([p2.minimumDue, p2.purchases, p2.payments, p2.uncoveredCarried], [0, 50, 0, 50]);
  // Within one period, timing is aggregate: an earlier payment covers a later purchase.
  ready(run(world([['bills', 50, '2026-10-02', 'cash'], ['card', -50, '2026-10-02', 'credit'],
    ['card', 50, '2026-10-03', 'purchase']], { asOf: '2026-10-04', minimumDate: '2026-09-25' })), 0, 'aggregate within the period');
}
// 10. The opening: earlier card activity is existing debt, and an opening that
// is still ahead of the as-of protects nothing yet.
{
  ready(run(world([['card', 80, '2026-09-17', 'purchase'], ['card', 30, null, 'purchase']],
    { windowStart: '2026-09-15' })), 30, 'pre-opening purchase is existing debt');
  const ahead = world([['card', 80, null, 'purchase']]);
  ahead.data.plan.cardPurchaseCoverage.opening.asOf = '2026-10-02';
  ready(run(ahead), 0, 'opening ahead of the as-of: all card activity is existing debt');
  const offPayday = world([['card', 80, null, 'purchase']]);
  offPayday.data.plan.cardPurchaseCoverage.opening.asOf = '2026-09-19';
  withheld(run(offPayday), 'coverage-opening-not-pay-period-start', 'the opening must be a payday');
  const unconfirmed = world([['card', 80, null, 'purchase']]);
  unconfirmed.data.plan.cardPurchaseCoverage.opening.confirmed = false;
  withheld(run(unconfirmed), 'coverage-opening-unconfirmed', 'an unconfirmed opening withholds');
  const mixed = world([['card', 80, null, 'purchase']]);
  mixed.data.plan.cardPurchaseCoverage.payments = [{ id: 'x', confirmed: true }];
  withheld(run(mixed), 'coverage-records-invalid', 'intent records are not combined with the aggregate rule');
}
// 10b. A represented scheduled payment. A represented card minimum is owned by
// the minimum-first step (never carved twice); another represented scheduled
// occurrence on the same cash leg settles first and covers no purchase.
{
  const represent = (id, actual) => packet => {
    const cash = packet.transactions.find(tx => tx.atlasAccountId === 'chequing-a');
    packet.representedActuals.push({ id, date: '2026-09-20', actual, transactionId: cash.id });
  };
  const min = run(world([['card', 80, null, 'purchase'], ['bills', 105, null, 'cash'], ['card', -105, null, 'credit']]), represent('travel', 25));
  ready(min, 0, 'represented minimum is the minimum, once');
  assert.equal(min.coverage.payments[0].minimumPayment, 25);
  assert.equal(min.coverage.payments[0].scheduledPayment, undefined);
  const other = run(world([['card', 80, null, 'purchase'], ['bills', 105, null, 'cash'], ['card', -105, null, 'credit']]), represent('card-paid-bill', 10));
  ready(other, 10, 'a represented card-paid bill settles first: 105 - 10 - 25 = 70 of 80');
  assert.equal(other.coverage.payments[0].scheduledPayment, 10);
  withheld(run(world([['card', 80, null, 'purchase'], ['bills', 20, null, 'cash'], ['card', -20, null, 'credit']]), represent('travel', 25)),
    'coverage-payment-scheduled-overlap-unresolved', 'a represented amount above the pair is unresolved');
}
// 11. Conservation through Forecast's published Bills path. Each snapshot's
// observed Bills cash and card debt follow from the rows; the Bills period end
// (cash - 25 minimum - remaining household hold - uncovered reserve) plus any
// excess repaid toward existing debt (and, until #841, the covered minimum)
// equals the no-activity value 500 - 25 - 150
// = 325 in every state, so no purchase is deducted twice against the hold.
{
  const snapshots = [
    ['none', [], 500, 400, 0, 0],
    ['purchase', [['card', 80, null, 'purchase']], 500, 480, 80, 0],
    ['partial', [['card', 80, null, 'purchase'], ['bills', 55, null, 'cash'], ['card', -55, null, 'credit']], 445, 425, 25, 0],
    ['full', [['card', 80, null, 'purchase'], ['bills', 105, null, 'cash'], ['card', -105, null, 'credit']], 395, 375, 0, 0],
    ['above', [['card', 80, null, 'purchase'], ['bills', 125, null, 'cash'], ['card', -125, null, 'credit']], 375, 355, 0, 20],
    ['refund', provedRefund(80, 12), 500, 468, 68, 0],
  ];
  for (const [name, rows, cash, debt, reserve, excess] of snapshots) {
    const s = run(world(rows));
    ready(s, reserve, 'conservation ' + name);
    assert.equal(s.period.liveCurrentBalance, cash, name + ': Bills cash');
    assert.equal(s.observed.data.debts[0].balance, debt, name + ': card debt');
    const bills = s.period.billsAccountPeriodBalance;
    assert.equal(bills.status, 'ready', name + ': ' + JSON.stringify(bills.issues));
    // The linked refund reduces both spending and reserve to 68; 82 of the 150 allowance remains.
    // Astra A4: the Bills row consumes minimumCoverage[], so a covered
    // minimum is no longer deducted a second time (main pinned
    // bills + excess + minimumCovered = 325, the interim double deduction).
    // 350 by amendment 3.8: this 325 is 25 low, on the cautious side. Known, after the switch.
    assert.equal(bills.amount + excess, 325, name + ': Bills period end conserves');
    assert.equal(s.period.fromTodayFunding.availableNow, bills.amount, name + ': one published available figure');
    assert.equal(s.period.predictedEndingBalance, s.period.balanceAfterDeductions, name + ': income-led ending published');
  }
}
// 12. The operating plan becomes available on an invented live packet that
// satisfies the rule: predicted ending balance, payday allocation and
// spendable cash all publish.
{
  const Assistant = require('../scripts/assistant-packet');
  const s = run(world([['card', 80, null, 'purchase'], ['bills', 105, null, 'cash'], ['card', -105, null, 'credit']]));
  assert.notEqual(s.period.predictedEndingBalance, null, 'predicted ending balance publishes');
  assert.notEqual(s.advice.paydayAllocation.available, null, 'payday allocation publishes');
  const packet = Assistant.buildPacket({ data: s.observed.data, periods: null, questionsMarkdown: '' });
  assert.notEqual(packet.forecast.status, 'unavailable', 'assistant forecast available');
  assert.notEqual(packet.current.spendableHouseholdCash.value, null, 'spendable household cash publishes');
  // An unknown credit of 80 back into Bills. Amendment 3.3, decision 2: it is ignored until identified, and no figure reads high
  // because of it. The coverage and the forecast stay available; only the spendable figures are withheld (decision 4).
  const held = run(world([['card', 80, null, 'purchase'], ['bills', -80, null, 'cash']]));
  assert.equal(held.coverage.status, 'ready', 'the unknown credit into Bills is ignored: coverage stays available (Amendment 3.3, decision 2)');
  const heldPacket = Assistant.buildPacket({ data: held.observed.data, periods: null, questionsMarkdown: '' });
  assert.equal(heldPacket.forecast.status, 'ok', 'the forecast stays available (Amendment 3.3, decision 2)');
  assert.equal(heldPacket.current.spendableHouseholdCash.value, null);
  // Surplus must be the same with and without the unknown 80. By hand it is 1,000 pay - 150 budget = 850: the 80 purchase covers the
  // card's 25 minimum (Amendment 3.8: the larger of the two, never both) and sits inside the budget.
  const without = Assistant.buildPacket({ data: run(world([['card', 80, null, 'purchase']])).observed.data, periods: null, questionsMarkdown: '' });
  assert.deepEqual([heldPacket, without].map(p => p.forecast.payPeriodTotals.periods[0].stackSurplus.amount), [850, 850], 'the packet Surplus is the same with and without the unknown 80, 850 by hand');
}
// 13. A static (unobserved) plan with the canonical empty-opening policy stays
// on the incumbent path: the standing rule alone is not card evidence.
{
  const F = require('../public/forecast');
  const data = JSON.parse(JSON.stringify(require('../data.json')));
  assert.equal(data.plan.cardPurchaseCoverage.rule, 'aggregate-per-card-per-pay-period');
  assert.deepEqual(data.plan.cardPurchaseCoverage.opening.purchases, [], 'canonical opening carries no amounts');
  const withRule = F.recommend(data.plan, '2026-11-04', { debts: data.debts });
  delete data.plan.cardPurchaseCoverage;
  const without = F.recommend(data.plan, '2026-11-04', { debts: data.debts });
  assert.equal(withRule.cardPurchaseCoverage, undefined);
  assert.equal(JSON.stringify(withRule), JSON.stringify(without), 'static publication unchanged by the policy');
}
// 14. Pay-down-only manual cards (owner fact, Dale 2026-11-04): no feed, no
// new purchases; the required inflow is the minimum only. A posted household
// debit with that card's payment identity pays the minimum, then debt.
{
  const mbna = (rows, extra = {}) => world(rows, { card: 'mbna', payDownOnly: ['mbna', 'triangle'], ...extra });
  const pay = (amount, payee = 'MBNA M/C') => ['bills', amount, null, 'cash', { payee, category_name: 'DEBT&PAYMENTS' }];
  const paid = run(mbna([pay(25)]));
  ready(paid, 0, 'pay-down card, minimum paid');
  assert.deepEqual(paid.coverage.minimumCoverage.map(m => [m.obligationId, m.due, m.covered, m.status, m.paymentIds]),
    [['mbna-minimum', 25, 25, 'covered-by-payment', ['coverage-payment-1']]]);
  assert.equal(paid.coverage.purchases.length, 0, 'zero new purchases');
  const more = run(mbna([pay(60)]));
  ready(more, 0, 'pay-down card, excess to debt');
  assert.deepEqual([more.coverage.payments[0].minimumPayment, more.coverage.payments[0].backfill,
    more.coverage.payments[0].cardPayment, more.coverage.payments[0].otherPurpose], [25, 0, 35, 'prior-debt']);
  const unpaid = run(mbna([]));
  ready(unpaid, 0, 'pay-down card, minimum unpaid: nothing to protect beyond the minimum row');
  assert.deepEqual(unpaid.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[0, 'to-confirm']]);
  const part = run(mbna([pay(10)]));
  assert.deepEqual(part.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[10, 'partial']]);
  // Triangle's CAN TIRE MC identity names the triangle card, never MBNA.
  const triangle = run(world([pay(25, 'CAN TIRE MC')], { card: 'triangle', payDownOnly: ['mbna', 'triangle'] }));
  ready(triangle, 0, 'triangle pay-down');
  assert.equal(triangle.coverage.minimumCoverage[0].status, 'covered-by-payment');
  // A generic TFR-TO C/C cannot be tied to the pay-down card: unconfirmed.
  // Since the lead's 2026-11-18 dispatch (Dale) it pays no card: an estimate,
  // the minimum still to confirm (unpaid), the debit listed To confirm.
  const generic = run(mbna([['bills', 25, null, 'cash']]));
  assert.equal(generic.coverage.trust, 'estimated', 'generic C/C transfer: an estimate');
  assert.equal(generic.coverage.toConfirm.length, 1, 'generic C/C transfer: one To-confirm row');
  assert.deepEqual(generic.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[0, 'to-confirm']],
    'generic C/C transfer: the minimum is not paid by it');
  // Activity on a no-feed card contradicts the owner fact and withholds.
  cardScoped(run(mbna([['card', 30, null, 'purchase']])), 'mbna', 'coverage-pay-down-card-activity-unexpected', 'unexpected purchase');
  // Owner direction (Dale, #821, 2026-12-01): a payment onto a pay-down-only
  // card is counted when it shows up. Its card-side receipt is never
  // unexpected activity; a new charge still is.
  const noted = { notes: 'card payment: MBNA; from Bills', category_name: 'Transfer' };
  const receipt = run(mbna([['bills', 25, null, 'cash'], ['card', -25, null, 'credit', noted]]));
  ready(receipt, 0, 'noted receipt with its unnoted Bills debit: coverage ready');
  assert.notEqual(receipt.coverage.trust, 'estimated', 'the paired receipt leaves nothing to confirm');
  assert.equal((receipt.coverage.toConfirm || []).length, 0, 'the paired receipt leaves nothing to confirm');
  assert.deepEqual(receipt.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[25, 'covered-by-payment']],
    'the receipt and its Bills debit pay the minimum');
  assert.notEqual(receipt.period.fromTodayFunding.availableNow, null, 'the pay-period totals publish');
  assert.ok(!receipt.coverage.issues.some(i => i.code === 'coverage-payment-destination-unconfirmed'));
  const categorised = run(mbna([['bills', 60, null, 'cash'], ['card', -60, null, 'credit']]));
  ready(categorised, 0, 'card-payment receipt paired with its Bills debit');
  assert.deepEqual([categorised.coverage.payments[0].minimumPayment, categorised.coverage.payments[0].cardPayment], [25, 35]);
  // The same payment seen on both sides (payee-identified debit and the card's
  // receipt) counts once.
  const both = run(mbna([pay(25), ['card', -25, null, 'credit', noted]]));
  ready(both, 0, 'payee-identified debit and its receipt');
  assert.equal(both.coverage.payments.length, 1, 'one payment, not two');
  assert.equal((both.coverage.toConfirm || []).length, 0, 'the receipt is that payment, not a second one to confirm');
  assert.deepEqual(both.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[25, 'covered-by-payment']]);
  // A receipt with no household cash leg pays no card: To confirm, not blank.
  const alone = run(mbna([['card', -25, null, 'credit', noted]]));
  assert.equal(alone.coverage.status, 'ready', JSON.stringify(alone.coverage.issues));
  assert.equal(alone.coverage.trust, 'estimated', 'unpaired receipt: an estimate');
  assert.deepEqual(alone.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[0, 'to-confirm']]);
  assert.notEqual(alone.period.fromTodayFunding.availableNow, null, 'unpaired receipt: totals still publish');
  // #1983: a shop refund (grouped or ungrouped) on a pay-down-only card is not
  // a card-payment receipt and must not pair with an unnoted Bills debit.
  const spendingRefund = run(world([['bills', 10, null, 'cash'],
    ['card', -10, null, 'refund', { payee: 'Invented shop', is_group_parent: true }]]));
  assert.equal(spendingRefund.coverage.status, 'ready', 'spending-card grouped refund: coverage ready');
  assert.equal(spendingRefund.coverage.estimateBasis, 'card-coverage-rows-unconfirmed',
    'spending-card parent-only credit and Bills debit both stay unconfirmed');
  assert.equal(spendingRefund.coverage.payments.length, 0, 'spending-card grouped refund: no payment paired');
  const paydownGroupedRefund = run(mbna([['bills', 10, null, 'cash'],
    ['card', -10, null, 'refund', { payee: 'Invented shop', is_group_parent: true }]]));
  assert.equal(paydownGroupedRefund.coverage.status, 'ready', 'paydown grouped refund: no unexpected-activity withhold');
  assert.equal(paydownGroupedRefund.coverage.estimateBasis, 'card-coverage-rows-unconfirmed',
    'paydown grouped refund: the debit and unproved credit stay unconfirmed');
  assert.equal(paydownGroupedRefund.coverage.payments.length, 0, 'paydown grouped refund: no payment paired');
  assert.equal(paydownGroupedRefund.coverage.payDownBeyondMinimum.length, 0,
    'paydown grouped refund: no manualCardPaymentBeyondMinimum');
  assert.deepEqual(paydownGroupedRefund.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[0, 'to-confirm']],
    'paydown grouped refund: minimum stays unpaid');
  paidBackUnproved(paydownGroupedRefund, 'mbna', 'paydown grouped refund: Credit Paid back is unknown, not a proved 0');
  const paydownUngroupedRefund = run(mbna([['bills', 10, null, 'cash'],
    ['card', -10, null, 'refund', { payee: 'Invented shop' }]]));
  assert.equal(paydownUngroupedRefund.coverage.status, 'ready', 'paydown ungrouped refund: no unexpected-activity withhold');
  assert.equal(paydownUngroupedRefund.coverage.estimateBasis, 'card-coverage-rows-unconfirmed',
    'paydown ungrouped refund: both destination and credit purpose stay unconfirmed');
  assert.equal(paydownUngroupedRefund.coverage.payments.length, 0, 'paydown ungrouped refund: no payment paired');
  assert.equal(paydownUngroupedRefund.coverage.payDownBeyondMinimum.length, 0,
    'paydown ungrouped refund: no manualCardPaymentBeyondMinimum');
  assert.deepEqual(paydownUngroupedRefund.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[0, 'to-confirm']],
    'paydown ungrouped refund: minimum stays unpaid');
  // #1994: a standalone group parent labelled Credit Card Payment (no child rows)
  // must not pair on either a pay-down card or a spending card, while a
  // separately evidenced two-child payment group still pairs cleanly.
  const paydownStandaloneParent = run(mbna([['bills', 10, null, 'cash'],
    ['card', -10, null, 'credit', { payee: 'PAYMENT RECEIVED', is_group_parent: true }]]));
  assert.equal(paydownStandaloneParent.coverage.status, 'ready', 'paydown standalone group parent: coverage ready');
  assert.equal(paydownStandaloneParent.coverage.estimateBasis, 'card-coverage-rows-unconfirmed',
    'paydown standalone group parent: destination and credit purpose stay unconfirmed');
  assert.equal(paydownStandaloneParent.coverage.payments.length, 0, 'paydown standalone group parent: no payment paired');
  assert.equal(paydownStandaloneParent.coverage.payDownBeyondMinimum.length, 0,
    'paydown standalone group parent: no manualCardPaymentBeyondMinimum');
  assert.deepEqual(paydownStandaloneParent.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[0, 'to-confirm']],
    'paydown standalone group parent: minimum stays unpaid');
  paidBackUnproved(paydownStandaloneParent, 'mbna', 'paydown standalone group parent: Credit Paid back is unknown, not a proved 0');
  const spendingStandaloneParent = run(world([['bills', 10, null, 'cash'],
    ['card', -10, null, 'credit', { payee: 'PAYMENT RECEIVED', is_group_parent: true }]]));
  assert.equal(spendingStandaloneParent.coverage.status, 'ready', 'spending standalone group parent: coverage ready');
  assert.equal(spendingStandaloneParent.coverage.estimateBasis, 'card-coverage-rows-unconfirmed',
    'spending standalone group parent: destination and credit purpose stay unconfirmed');
  assert.equal(spendingStandaloneParent.coverage.payments.length, 0, 'spending standalone group parent: no payment paired');
  paidBackUnproved(spendingStandaloneParent, 'travelvisa', 'spending standalone group parent: Credit Paid back is unknown, not a proved 0');
  const twoChildPaydownGroup = run(mbna([
    ['card', 0, null, 'credit', { id: 9100, is_group_parent: true }],
    ['bills', 25, null, 'cash', { id: 9101, parent_id: 9100, category_name: 'Transfer' }],
    ['card', -25, null, 'credit', { id: 9102, parent_id: 9100, category_name: 'Transfer' }],
  ]));
  ready(twoChildPaydownGroup, 0, 'two-child payment group on pay-down card still pairs');
  assert.equal(twoChildPaydownGroup.coverage.payments.length, 1, 'two-child pay-down payment group: one payment paired');
  assert.deepEqual(twoChildPaydownGroup.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[25, 'covered-by-payment']],
    'two-child pay-down payment group: pays the minimum');
  const twoChildSpendingGroup = run(world([
    ['card', 25, null, 'purchase'],
    ['card', 0, null, 'credit', { id: 9200, is_group_parent: true }],
    ['bills', 25, null, 'cash', { id: 9201, parent_id: 9200, category_name: 'Transfer' }],
    ['card', -25, null, 'credit', { id: 9202, parent_id: 9200, category_name: 'Transfer' }],
  ]));
  ready(twoChildSpendingGroup, 0, 'two-child payment group on spending card still pairs; its 25 meets the minimum and repays the purchase (3.8)');
  assert.equal(twoChildSpendingGroup.coverage.payments.length, 1, 'two-child spending payment group: one payment paired');
  assert.deepEqual(twoChildSpendingGroup.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[25, 'covered-by-payment']],
    'two-child spending payment group: pays the minimum');
  // New spending beside a receipt still withholds.
  cardScoped(run(mbna([['bills', 25, null, 'cash'], ['card', -25, null, 'credit', noted], ['card', 30, null, 'purchase']])),
    'mbna', 'coverage-pay-down-card-activity-unexpected', 'a new purchase beside a receipt');
  cardScoped(run(mbna([['card', 40, null, 'credit']])), 'mbna', 'coverage-pay-down-card-activity-unexpected',
    'a charge filed as a card payment is still new activity');
  // One card's unexpected row changes nothing on another card: the ordinary card's 80 purchase is still owed in full and
  // listed, and only the pay-down card is To confirm; the reserve is the 80 plus the 30 held.
  const beside = run(world([['card2', 30, null, 'purchase'], ['card', 80, null, 'purchase']], { twoCards: true, payDownOnly: ['mbna'] }));
  cardScoped(beside, 'mbna', 'coverage-pay-down-card-activity-unexpected', 'an unexpected row on one card beside an ordinary card');
  assert.deepEqual(beside.coverage.purchases.map(p => [p.accountLabel, p.amount, p.remaining]).sort(),
    [['Invented card', 80, 80], ['Second invented card', 30, 30]], 'the other card keeps its own purchase unchanged');
  assert.equal(beside.coverage.reservedCash, 110, 'reserve: 80 + the 30 held');
  // The same row beside an unknown credit into Bills. Amendment 3.3, decision 2: the credit is ignored until identified, so the
  // reserve is the 30 alone and no figure reads high because of the 20; decision 4: available now is withheld.
  {
    const alone = run(mbna([['card', 30, null, 'purchase']])), both = run(mbna([['card', 30, null, 'purchase'], ['bills', -20, null, 'cash']]));
    ready(both, 30, 'an unknown credit into Bills is ignored');
    assert.deepEqual(both.coverage.unconfirmedCards, alone.coverage.unconfirmedCards, 'only the pay-down card is To confirm, as without the credit');
    assert.equal(both.period.stackSummary.surplus.amount, alone.period.stackSummary.surplus.amount, 'Surplus is the same with and without the unknown 20');
    assert.equal(both.period.fromTodayFunding.availableNow, null, 'no usable cash claim from an unknown credit');
  }
  // Interest marker (Grok Bot, D1): a posted debit on a pay-down-only card is
  // expected interest only when its ORIGINAL bank description states interest
  // or a finance charge, or its category is an interest category. Invented
  // rows, literal expectations written from the rule.
  const UNEXPECTED = 'coverage-pay-down-card-activity-unexpected';
  const charge = extra => run(mbna([['card', 30, null, 'purchase', { category_name: 'Uncategorized', ...extra }]]));
  const bankSays = text => charge({ original_name: text });
  ready(bankSays('Interest charged'), 0, 'A: original description says interest');
  ready(bankSays('FINANCE CHARGE'), 0, 'A2: original description says finance charge');
  ready(charge({ original_name: 'Invented bank', category_name: 'Interest Charge' }), 0, 'C: interest category, neutral description');
  // B: nothing in the description or category: unexpected, exactly as before.
  cardScoped(bankSays('Invented merchant'), 'mbna', UNEXPECTED, 'B: neutral description, no interest category');
  // D (mutant): amount alone is never a marker, at any size.
  for (const cents of [30, 0.01, 12.34, 250]) {
    cardScoped(run(mbna([['card', cents, null, 'purchase', { original_name: 'Invented merchant', category_name: 'Uncategorized' }]])),
      'mbna', UNEXPECTED, 'D: amount ' + cents + ' with no words and no category');
  }
  // The marker is the bank's own description, whole words, on a posted debit.
  cardScoped(charge({ payee: 'Interest charge', original_name: 'Invented merchant' }), 'mbna', UNEXPECTED, 'a renamed payee is not the bank description');
  cardScoped(charge({ payee: 'Interest charge' }), 'mbna', UNEXPECTED, 'no original description known: the payee is not it');
  cardScoped(bankSays('Disinterested Invented Co'), 'mbna', UNEXPECTED, 'a word that merely contains interest');
  cardScoped(charge({ original_name: 'Interest charged', is_pending: true }), 'mbna', UNEXPECTED, 'a pending row is not marked');
  cardScoped(charge({ original_name: 'Invented merchant', category_name: 'Groceries' }), 'mbna', UNEXPECTED, 'a spending category is not interest');
  // Beside interest, a real purchase on the same card is still unexpected.
  cardScoped(run(mbna([['card', 30, null, 'purchase', { original_name: 'Interest charged', category_name: 'Uncategorized' }],
    ['card', 30, null, 'purchase']])), 'mbna', UNEXPECTED, 'interest does not excuse a purchase beside it');
  // A stale manual balance keeps its own date and is refused as current; a
  // higher stale balance is never counted as a household purchase.
  const stale = run(mbna([], { edit: x => {
    const card = x.payload.accounts[3];
    card.balance = 450;
    card.balance_as_of = card.balance_last_update = card.updated_at = '2026-08-01T00:00:00Z';
  } }));
  const refused = stale.observed.data.liveOverlay.refused.find(r => r.locator === 'debts:mbna');
  assert.equal(refused.reason, 'stale-not-current', 'the stale manual balance is not presented as current');
  assert.equal(refused.evidenceDate, '2026-07-31', 'it keeps its own household-dated as-of');
  assert.equal(stale.observed.data.debts[0].balance, 400, 'the stale balance does not overwrite the plan balance');
  ready(stale, 0, 'an unexplained balance increase is never a purchase');
  assert.equal(stale.coverage.purchases.length, 0);
}
// 15. Atlas executable review on #849 (2015b0b): with the production Savings
// shape (a configured purpose-reserve pool mapped household-reserve), an
// identified Savings payment to a pay-down-only card must keep its card
// identity. A Bills payment pays the minimum; a Savings payment does not
// (#1916, Grok Bot, rule 17: only the debit's own account shows who paid).
{
  const reserve = { reserveSavings: true, savingsOpening: 1000, payDownOnly: ['mbna', 'triangle'] };
  for (const [card, payee] of [['mbna', 'MBNA PAYMENT'], ['triangle', 'CAN TIRE MC']]) {
    for (const account of ['bills', 'savings']) {
      const s = run(world([[account, 25, null, 'cash', { payee, category_name: 'DEBT&PAYMENTS' }]], { ...reserve, card }));
      const leg = s.packet.transactions.find(tx => tx.amount === 25);
      assert.equal(leg.cardPaymentDestination, card, `${card} from ${account}: the observer keeps the card identity`);
      ready(s, 0, `${card} pay-down payment from ${account}`);
      assert.deepEqual(s.coverage.minimumCoverage.map(m => [m.covered, m.status]),
        account === 'bills' ? [[25, 'covered-by-payment']] : [[0, 'to-confirm']],
        `${card} from ${account}: the minimum is ${account === 'bills' ? 'covered' : 'not met by a Savings payment'}`);
    }
  }
  // Guards stay: a generic C/C from Savings names no card; an unpaired Savings
  // payment leg has an unknown destination. Since the lead's 2026-11-18
  // dispatch (Dale) each pays no card: an estimate, listed To confirm.
  const generic = run(world([['savings', 25, null, 'cash', { payee: 'TFR-TO C/C' }]], { ...reserve, card: 'mbna' }));
  assert.equal(generic.coverage.trust, 'estimated', 'generic C/C from reserve Savings: an estimate');
  assert.equal(generic.coverage.toConfirm.length, 1, 'generic C/C from reserve Savings: To confirm');
  const feed = { reserveSavings: true, savingsOpening: 1000 };
  const unpaired = run(world([['card', 80, null, 'purchase'], ['savings', 80, null, 'cash']], feed));
  assert.equal(unpaired.coverage.trust, 'estimated', 'unpaired Savings payment: an estimate');
  assert.equal(unpaired.coverage.reservedCash, 80, 'unpaired Savings payment: the purchase stays reserved');
  // A paired reserve-Savings payment to a feed card is a coverage inflow. The
  // Savings walk's own qualification of that outflow is the NEXT PR (#843
  // finding 11); only the card ledger and the Bills period end are pinned.
  const paired = run(world([['card', 80, null, 'purchase'], ['savings', 105, null, 'cash'], ['card', -105, null, 'credit']], feed));
  assert.equal(paired.coverage.status, 'ready', JSON.stringify(paired.coverage.issues));
  assert.equal(paired.coverage.reservedCash, 80);
  assert.equal(paired.period.billsAccountPeriodBalance.amount, 325, 'a Savings payment without a note releases neither the purchase hold nor the minimum');
}
// 16. The history horizon (placed in this suite by the lead, #1620
// 7234317440). Card coverage stops qualifying 121 days after its confirmed
// opening, on a healthy ledger. This pins that boundary so it cannot move unseen, and so the
// rolling-opening work has a red-to-green target (steady-state audit, #1611
// 7233167483; build plan step 1, #1611 7234072548).
//
// Failure this detects: the day card coverage runs out of history changes, or
// the refusal stops being the history stamp alone.
// Decision it can change: whether a change to the reader's history window, the
// coverage opening or the coverage gate may merge without the boundary being
// re-stated here.
//
// Why the boundary exists (read, not asserted): the live reader asks for a
// bounded stretch of posted history (scripts/provider-observe.js,
// postedHistoryDaysForCarriedSettlement), and Forecast needs history from the
// confirmed opening through the as-of (public/forecast.js,
// coverage-history-incomplete). When the opening is older than the window, the
// first day of history is no longer read. Since #2531 the reader reaches back to
// the opening however old it is, whether or not the cash plan shares its date, up
// to OPENING_HISTORY_DAYS (1096, three years).
//
// Invented numbers only. World (test/fixtures/card-coverage-aggregate-world.js):
// Bills 500, one card with debt 400, one 80 card purchase on the opening day,
// never repaid. The opening is 2026-09-18. Expected dates are worked by hand:
//   opening + 120 days = 2027-01-16  (September has 12 days left after the
//   18th, then 31 + 30 + 31 = 92, then 16 January days: 12 + 92 + 16 = 120)
//   opening + 121 days = 2027-01-17
//   opening + 366 days = 2027-09-19, opening + 367 days = 2027-09-20 (no leap day between)
//   opening + 1096 days = 2029-09-18 (three years, one leap day), + 1097 days = 2029-09-19
// and the window start the reader should ask for is the as-of minus the days it
// returns, also worked by hand below. The 80 purchase is unpaid on every day,
// so the reserve is 80 whenever coverage is ready.
//
// WHEN THE ROLLING OPENING LANDS: cases 3b and 3c (the withheld days) are the
// behaviour it removes. That change updates them in the same pull request and
// says so in its merge card. Cases 1, 2, 3 and 4 should keep holding.
{
  const O = require('../scripts/provider-observe');

  const OPENING = '2026-09-18';
  const PURCHASE = [['card', 80, OPENING, 'purchase']];
  let checks = 0;
  const check = (cond, msg) => { assert.ok(cond, msg); checks++; };

  // Calendar arithmetic independent of Forecast: whole UTC days on a plain Date.
  function plusDays(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }

  // One observation on a given as-of. The window is the one the real reader
  // derives from the plan, unless `windowStart` overrides it (the control).
  // A bounded read returns only rows inside its window, so older rows are dropped.
  // `cashOpening` moves only the cash plan's opening date, which splits the two openings.
  function observe(asOf, windowStart, cashOpening) {
    const split = w => { if (cashOpening) w.data.plan.opening.asOf = cashOpening; };
    const probe = world(PURCHASE, { asOf, edit: split });
    const now = probe.payload.fetchedAt;
    const days = O.postedHistoryDaysForCarriedSettlement({ now, plan: probe.data.plan, debts: probe.data.debts });
    const derivedStart = O.lunchMoneyTransactionsUrl(now, days).startDate;
    const start = windowStart || derivedStart;
    const x = world(PURCHASE, { asOf, windowStart: start,
      edit: w => { split(w); w.payload.transactions = w.payload.transactions.filter(t => t.date >= start); } });
    return { days, derivedStart, start, rows: x.payload.transactions.length, ...run(x) };
  }
  const issues = s => (s.coverage.issues || []).map(i => (i && i.code) || i);

  // 0. The hand-worked dates, and the constant this test is about.
  check(plusDays(OPENING, 120) === '2027-01-16', 'opening + 120 days is 2027-01-16');
  check(plusDays(OPENING, 121) === '2027-01-17', 'opening + 121 days is 2027-01-17');
  check(plusDays(OPENING, 366) === '2027-09-19', 'opening + 366 days is 2027-09-19');
  check(plusDays(OPENING, 367) === '2027-09-20', 'opening + 367 days is 2027-09-20');
  check(O.RECONCILE_HISTORY_DAYS === 120, 'the reconcile history cap is 120 days (got ' + O.RECONCILE_HISTORY_DAYS + ')');
  check(plusDays(OPENING, 1096) === '2029-09-18', 'opening + 1096 days is 2029-09-18');
  check(O.OPENING_HISTORY_DAYS === 1096, 'the opening is read for 1096 days (got ' + O.OPENING_HISTORY_DAYS + ')');

  // 1. Inside the horizon the reader reaches back to the opening and coverage is
  //    ready with the unpaid 80 reserved. Day 0, a mid-point and day 119.
  for (const n of [0, 60, 119]) {
    const asOf = plusDays(OPENING, n);
    const s = observe(asOf);
    check(s.derivedStart <= OPENING, 'day ' + n + ': the window starts on or before the opening (got ' + s.derivedStart + ')');
    check(s.rows === 1, 'day ' + n + ': the opening-day purchase is read');
    check(s.coverage.status === 'ready' && issues(s).length === 0, 'day ' + n + ': coverage ready ' + JSON.stringify(issues(s)));
    check(s.coverage.reservedCash === 80, 'day ' + n + ': the unpaid 80 is reserved (got ' + s.coverage.reservedCash + ')');
  }

  // 2. Day 120: the window starts on the opening itself, and the reserve is still 80.
  {
    const asOf = '2027-01-16';
    const s = observe(asOf);
    check(s.days === 120, 'day 120: the reader asks for 120 days (got ' + s.days + ')');
    check(s.derivedStart === OPENING, 'day 120: the window starts on the opening day (got ' + s.derivedStart + ')');
    check(s.derivedStart === plusDays(asOf, -120), 'day 120: window start is the as-of minus 120 days');
    check(s.rows === 1, 'day 120: the opening-day purchase is still read');
    check(s.coverage.status === 'ready' && issues(s).length === 0, 'day 120: coverage ready ' + JSON.stringify(issues(s)));
    check(s.coverage.reservedCash === 80, 'day 120: the unpaid 80 is reserved');
    check(s.packet.coverageStart === OPENING, 'day 120: published coverage starts on the opening');
    check(!s.advice.cardCoverageUnavailable, 'day 120: the plan does not report card coverage unavailable');
  }

  // 3. Day 121 is read like day 120, with one shared opening (#2206) and with two (#2531).
  const SPLIT = '2026-12-11';
  for (const cashOpening of [undefined, SPLIT]) {
    const asOf = '2027-01-17';
    const s = observe(asOf, undefined, cashOpening);
    check(s.days === 121, 'day 121: the reader asks for 121 days (got ' + s.days + ')');
    check(s.derivedStart === OPENING, 'day 121: the window starts on the opening day (got ' + s.derivedStart + ')');
    check(s.derivedStart === plusDays(asOf, -121), 'day 121: window start is the as-of minus 121 days');
    check(s.rows === 1, 'day 121: the opening-day purchase is still read');
    check(s.coverage.status === 'ready', 'day 121: coverage ready (got ' + s.coverage.status + ')');
    check(JSON.stringify(issues(s)) === JSON.stringify([]), 'day 121: no issue ' + JSON.stringify(issues(s)));
    check(s.coverage.reservedCash === 80, 'day 121: the unpaid 80 is reserved (got ' + s.coverage.reservedCash + ')');
    check(s.packet.coverageStart === OPENING, 'day 121: published coverage starts on the opening');
    check(!s.advice.cardCoverageUnavailable, 'day 121: the plan does not report card coverage unavailable');
  }

  // More than a year later, and the last day the opening is read.
  for (const [asOf, n] of [['2027-09-19', 366], ['2027-09-20', 367], ['2029-09-18', 1096]]) for (const cashOpening of [undefined, SPLIT]) {
    const s = observe(asOf, undefined, cashOpening);
    check(s.days === n, 'day ' + n + ': the reader asks for ' + n + ' days (got ' + s.days + ')');
    check(s.derivedStart === OPENING, 'day ' + n + ': the window starts on the opening day (got ' + s.derivedStart + ')');
    check(s.rows === 1, 'day ' + n + ': the opening-day purchase is still read');
    check(s.coverage.status === 'ready' && issues(s).length === 0, 'day ' + n + ': coverage ready ' + JSON.stringify(issues(s)));
    check(s.coverage.reservedCash === 80, 'day ' + n + ': the unpaid 80 is reserved (got ' + s.coverage.reservedCash + ')');
  }

  // 3b and 3c. The first withheld day, day 1097, whether the openings are split or shared. The window
  // starts one day after the opening, the opening-day purchase is no longer read, and coverage is withheld for the
  // history stamp alone.
  const WITHHELD = [['split openings, day 1097', '2029-09-19', SPLIT, 1096], ['shared opening, day 1097', '2029-09-19', undefined, 1096]];
  for (const [name, asOf, cashOpening, cap] of WITHHELD) {
    const s = observe(asOf, undefined, cashOpening);
    check(s.days === cap, name + ': the reader still asks for ' + cap + ' days (got ' + s.days + ')');
    check(s.derivedStart === '2026-09-19', name + ': the window starts the day after the opening (got ' + s.derivedStart + ')');
    check(s.derivedStart === plusDays(asOf, -cap), name + ': window start is the as-of minus ' + cap + ' days');
    check(s.rows === 0, name + ': the opening-day purchase is outside the read');
    check(s.coverage.status === 'unavailable', name + ': coverage unavailable (got ' + s.coverage.status + ')');
    check(JSON.stringify(issues(s)) === JSON.stringify(['coverage-history-incomplete']),
      name + ': the only issue is the history stamp ' + JSON.stringify(issues(s)));
    check(s.coverage.reservedCash === null, name + ': no reserve is published, not zero (got ' + s.coverage.reservedCash + ')');
    check(s.packet.coverageStart === '2026-09-19', name + ': published coverage starts after the opening');
    check(!!s.advice.cardCoverageUnavailable, name + ': the plan reports card coverage unavailable');
  }

  // 4. Control: on each withheld day with the full history supplied, the same
  //    household is ready with the same 80 reserved. So the refusal comes from
  //    the read cap and from nothing in the ledger: the purchase is still unpaid
  //    and nothing else moved. This is the case a correct roll-forward must match.
  for (const [name, asOf, cashOpening] of WITHHELD) {
    const s = observe(asOf, OPENING, cashOpening);
    check(s.rows === 1, 'control, ' + name + ': with history from the opening the purchase is read');
    check(s.coverage.status === 'ready' && issues(s).length === 0, 'control, ' + name + ': coverage ready ' + JSON.stringify(issues(s)));
    check(s.coverage.reservedCash === 80, 'control, ' + name + ': the unpaid 80 is reserved (got ' + s.coverage.reservedCash + ')');
    check(!s.advice.cardCoverageUnavailable, 'control, ' + name + ': the plan does not report card coverage unavailable');
  }

  // 5. The boundary is exact, 20 days either side: every day up to the cap is
  //    ready with 80 reserved and every later day is withheld. No second cliff.
  for (const [name, cap, cashOpening] of [['split openings', 1096, SPLIT], ['shared opening', 1096, undefined]]) {
    let lastReady = null;
    let firstWithheld = null;
    let bad = null;
    for (let n = cap - 20; n <= cap + 20; n++) {
      const s = observe(plusDays(OPENING, n), undefined, cashOpening);
      const ready = s.coverage.status === 'ready' && s.coverage.reservedCash === 80;
      const withheld = s.coverage.status === 'unavailable' && s.coverage.reservedCash === null;
      if (!ready && !withheld) bad = n;
      if (ready) { if (firstWithheld !== null) bad = n; lastReady = n; }
      if (withheld && firstWithheld === null) firstWithheld = n;
    }
    check(bad === null, 'scan, ' + name + ': every day is cleanly ready or withheld, ready days first (bad day ' + bad + ')');
    check(lastReady === cap, 'scan, ' + name + ': the last ready day is day ' + cap + ' (got ' + lastReady + ')');
    check(firstWithheld === cap + 1, 'scan, ' + name + ': the first withheld day is day ' + (cap + 1) + ' (got ' + firstWithheld + ')');
  }

  console.log(`card coverage history horizon: ok (${checks} checks)`);
}
// Never blank, with a period key (Dot's control (a), #1965 7363229464). An unexpected row on a pay-down-only card holds that card's
// Credit row To confirm. The row's pay-period key and carry flag are recorded on unconfirmedCards, but nothing here releases a hold:
// the card stays To confirm in every period until the existing rules clear it (an interest marker or category, or the existing
// posted evidence). As of 2026-10-05 the active pay period starts 2026-10-02; the earlier one starts 2026-09-18 and the one before
// it 2026-09-04. Invented figures only.
{
  const base = { card: 'mbna', payDownOnly: ['mbna'], asOf: '2026-10-05' };
  const policyWith = covered => ({ rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['mbna'],
    opening: { asOf: '2026-09-18', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a',
      purchases: [{ ref: 'open-1', accountId: 'mbna', date: '2026-09-10', amount: 30, covered, categoryLabel: 'Groceries' }] } });
  const line = state => state.period.stackSummary.credit.lines.find(l => l.id === 'mbna');
  const toConfirm = state => line(state).stillToPayBack.reasons.join() === 'card-activity-unexpected';
  const read = (rows, covered) => run(world(rows, { ...base, ...(covered === undefined ? {} : { policy: policyWith(covered) }) }));
  const entry = state => state.coverage.unconfirmedCards;

  // Grok Bot (rule 17, #2124): "settled" comes from evidence, never arithmetic, and this PR adds no new way to release a hold. A
  // purchase of 30 in an earlier period, covered in full, is still held whatever the card's own reading says. The balance edit
  // sets the card's reading and its sync date.
  const balanceEdit = (balance, updated) => x => {
    const d = x.data.debts.find(d => d.id === 'mbna'); if (d) d.balance = balance;
    const a = x.payload.accounts.find(a => a.id === 3004);
    if (a) { a.balance = balance; a.updated_at = a.balance_last_update = updated ? updated + 'T17:00:00Z' : null; }
  };
  const readWith = (rows, covered, edit) => run(world(rows, { ...base, ...(covered === undefined ? {} : { policy: policyWith(covered) }), edit }));

  // A fresh sync reading nothing owing does not release the card: there is no balance-based release. It stays listed against its
  // own earlier period, never carried, and held.
  const syncZero = readWith([], 30, balanceEdit(0, '2026-10-05'));
  assert.deepEqual(entry(syncZero), [{ cardId: 'mbna', codes: ['coverage-pay-down-card-activity-unexpected'],
    periods: ['2026-09-04'], carried: false }], 'sync zero: listed against its own earlier period, not carried');
  assert.equal(toConfirm(syncZero), true, 'sync zero: the current card is still held (no balance-based release)');
  assert.equal(syncZero.coverage.status, 'ready', 'sync zero: coverage ready');
  // Owing, stale or unclear readings hold as well.
  assert.equal(toConfirm(read([], 30)), true, 'covered but the card reads owing: still held as a carry');
  assert.equal(toConfirm(readWith([], 30, balanceEdit(0, '2026-08-01'))), true, 'nothing owing from a stale sync: still held');
  assert.equal(toConfirm(readWith([], 30, balanceEdit(null, '2026-10-05'))), true, 'an unclear reading: still held');

  // The same purchase only partly covered (10 of 30): an unresolved carry on the same card holds the current card.
  const carried = read([], 10);
  assert.deepEqual(entry(carried), [{ cardId: 'mbna', codes: ['coverage-pay-down-card-activity-unexpected'],
    periods: ['2026-09-04'], carried: true }], 'carry: listed against its earlier period and carried');
  assert.equal(toConfirm(carried), true, 'carry: an unresolved carry from the same card holds the current card');
  assert.equal(carried.coverage.earlierPeriods.status, 'unconfirmed', 'carry: earlier periods are not published as a sum');

  // A new row in the current period holds the card, with or without the settled one beside it.
  for (const covered of [undefined, 30]) {
    const own = read([['card', 30, '2026-10-03', 'purchase']], covered);
    assert.equal(toConfirm(own), true, 'a row in the current period holds the card');
    assert.deepEqual(entry(own)[0].periods.slice(-1), ['2026-10-02'], 'its period key is the current pay period');
  }
  // A row dated in an earlier period, never covered, is an unresolved carry as well.
  assert.equal(toConfirm(read([['card', 30, '2026-09-22', 'purchase']])), true, 'an uncovered earlier-period row holds the card');
}
// Held-card list (module level, invented data): every listed card is held, whatever its period key, carry flag or reading; there is
// no release path in this module.
{
  const CP = require('../public/forecast-card-period.js');
  const entry = over => ({ cardId: 'mbna', codes: ['coverage-pay-down-card-activity-unexpected'], periods: ['2026-09-04'], carried: false, ...over });
  assert.deepEqual(CP.heldCardIds([entry()]), ['mbna'], 'an earlier-period row holds its card');
  assert.deepEqual(CP.heldCardIds([entry({ carried: true }), entry({ cardId: 'triangle', periods: [null] })]), ['mbna', 'triangle'],
    'a carry and an undated row hold their cards');
  assert.equal(CP.cardSettledByBalance, undefined, 'no settle helper is exported');
  assert.equal(CP.cardsToConfirmIn, undefined, 'no release helper is exported');
  assert.deepEqual(CP.heldCardIds(undefined), [], 'no list: nothing held');
}
console.log('card coverage aggregate rule: ok');
