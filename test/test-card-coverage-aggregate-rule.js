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

// #2496. Minimum proof and payment allocations still identify one debit.
// A verified Bills payment also reduces the same period's purchase hold.
// Unpaid minimums remain due separately (OD-088).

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
  withheld(run(world([purchase, credit({ is_pending: true })])), 'coverage-payment-or-credit-purpose-unconfirmed',
    'a standalone pending credit withholds coverage');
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
  ready(short, 60, 'twenty posted covers twenty of spending');
  assert.deepEqual(short.coverage.minimumCoverage.map(m => [m.covered, m.status]), [[20, 'partial']]);
  assert.equal(short.coverage.payments[0].minimumPayment, 20);
  assert.equal(short.coverage.payments[0].backfill, 0);
  const exact = run(world([['card', 80, null, 'purchase'], ['bills', 25, null, 'cash'], ['card', -25, null, 'credit']]));
  ready(exact, 55, 'the same twenty-five covers spending and the minimum');
  assert.deepEqual(exact.coverage.minimumCoverage.map(m => [m.covered, m.status, m.paymentIds]),
    [[25, 'covered-by-payment', ['coverage-payment-1']]], 'the minimum is covered by payment 1');
  const over = run(world([['card', 80, null, 'purchase'], ['bills', 50, null, 'cash'], ['card', -50, null, 'credit']]));
  ready(over, 30, 'all fifty paid reduces the purchase reserve');
  assert.deepEqual([over.coverage.payments[0].minimumPayment, over.coverage.payments[0].backfill,
    over.coverage.payments[0].cardPayment], [25, 25, 0]);
  // Two payments: the first pays the minimum, the second only purchases.
  const two = run(world([['card', 80, null, 'purchase'], ['bills', 10, '2026-09-18', 'cash'], ['card', -10, '2026-09-18', 'credit'],
    ['bills', 40, null, 'cash'], ['card', -40, null, 'credit']]));
  ready(two, 30, 'ten plus forty reduces the purchase reserve once');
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
  ready(s, 25, '80 spent less 55 paid');
  available(s, 445 - 0 - 70 - 25, 'only 25 of the purchase remains protected');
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
  assert.equal(later.coverage.payments[1].cardPayment, 25);
}
// A current minimum never unlocks an old purchase. Only the current
// purchases share these 25, regardless of the delivery order.
for (const current of [0, 25, 75]) {
  const rows = [['card', 40, '2026-09-22', 'purchase'],
    ['bills', 25, '2026-10-04', 'cash'], ['card', -25, '2026-10-04', 'credit']];
  if (current) rows.push(['card', current, '2026-10-03', 'purchase']);
  for (const order of [rows, rows.slice().reverse()]) {
    const observed = run(world(order, { asOf: '2026-10-04' }));
    ready(observed, 40 + Math.max(0, current - 25), 'current minimum respects the old hold');
    assert.equal(observed.coverage.earlierPeriods.remaining, 40);
  }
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
// inflow. Conservation: Savings is down 105, card debt is down 105, Bills cash
// is untouched, and the Bills protection for the purchases is released once.
// #1916 (Grok Bot, rule 17): only the debit's own account shows who paid, so the
// Savings payment never meets the Bills minimum: it covers the 80 purchase and the
// other 25 is prior debt. Bills period end = 500 - 25 (the minimum stays due from
// Bills) - (150 - 80 funded from Savings) = 405; 405 - 105 paid from Savings = 300.
{
  const s = run(world([['card', 80, null, 'purchase'], ['savings', 105, null, 'cash'], ['card', -105, null, 'credit']],
    { savingsOpening: 1000 }));
  ready(s, 0, 'Savings-funded payment covers the period purchases and pays prior debt, not the Bills minimum');
  assert.deepEqual([s.coverage.payments[0].minimumPayment, s.coverage.payments[0].backfill, s.coverage.payments[0].cardPayment], [0, 80, 25]);
  assert.equal(s.period.liveCurrentBalance, 500, 'Bills cash is untouched');
  assert.equal(s.observed.data.debts[0].balance, 375, 'card debt is down 105');
  const savings = s.observed.data.plan.startingCash.breakdown.find(row => row.id === 'savings');
  assert.equal(savings.value, 895, 'Savings is observed down 105');
  const bills = s.period.billsAccountPeriodBalance;
  assert.equal(bills.status, 'ready', JSON.stringify(bills.issues));
  assert.equal(bills.household.remaining, 70, 'the 80 purchase no longer needs Bills cash');
  assert.equal(bills.amount, 405);
  assert.equal(bills.amount - 105, 300, 'the 25 minimum is still Bills cash, so it leaves once more than a Bills-funded payment');
  // The from-today walk still deducts the uncovered minimum.
  available(s, 500 - 25 - 70 - 0, 'one published available figure');
  // Short: 50 from Savings covers 50 of the 80 purchase (never the Bills minimum), so 30 stays reserved.
  ready(run(world([['card', 80, null, 'purchase'], ['savings', 50, null, 'cash'], ['card', -50, null, 'credit']],
    { savingsOpening: 1000 })), 30, 'Savings-funded shortfall stays protected');
}
// 6b. Codex P1 on #849: a card payment from Weekly after a Bills-to-Weekly
// transfer must not release household protection already counted as Weekly
// funding. Lead dispatch U3 (census 11) reconciles it: the payment covers the
// card once. #1916 (Grok Bot, rule 17): only a debit from Bills meets the Bills
// minimum, so the Weekly payment covers the 80 purchase and the other 125 is prior
// debt; its non-household share (125) comes off the 205 Weekly funding. Hand-derived:
// available now = Bills 295 + Weekly 0 - 25 minimum (still due from Bills) - 70
// groceries left = 200; Bills period end = 295 - 25 - (150 - (205 - 125)) = 200.
// The two views agree.
{
  const s = run(world([['card', 80, null, 'purchase'],
    ['bills', 205, null, 'cash', { payee: 'AB123 TFR-TO 0000', original_name: 'AB123 TFR-TO 0000', category_name: 'Transfer' }],
    ['weekly', -205, null, 'cash', { payee: 'AB123 TFR-FR 0000', original_name: 'AB123 TFR-FR 0000', category_name: 'Transfer' }],
    ['weekly', 205, null, 'cash'], ['card', -205, null, 'credit']]));
  ready(s, 0, 'a Weekly-funded card payment covers the card once');
  assert.deepEqual([s.coverage.payments[0].minimumPayment, s.coverage.payments[0].backfill, s.coverage.payments[0].cardPayment], [0, 80, 125]);
  available(s, 200, 'Weekly-funded: available now');
  assert.equal(s.period.billsAccountPeriodBalance.amount, 200, 'Weekly-funded: Bills period end agrees');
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
// 11. Bills holds 150 for groceries plus any unpaid minimum.
// After a verified payment, only dollars above the 80 spent reduce
// the 350 remainder further. Check against observed cash and debt.
{
  const snapshots = [
    ['none', [], 500, 400, 0, 0],
    ['purchase', [['card', 80, null, 'purchase']], 500, 480, 80, 0],
    ['partial', [['card', 80, null, 'purchase'], ['bills', 55, null, 'cash'], ['card', -55, null, 'credit']], 445, 425, 25, 0],
    ['full', [['card', 80, null, 'purchase'], ['bills', 105, null, 'cash'], ['card', -105, null, 'credit']], 395, 375, 0, 25],
    ['above', [['card', 80, null, 'purchase'], ['bills', 125, null, 'cash'], ['card', -125, null, 'credit']], 375, 355, 0, 45],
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
    const stillDue = ['none', 'purchase', 'refund'].includes(name) ? 25 : 0;
    assert.equal(bills.amount + excess, 500 - 150 - stillDue, name + ': Bills period end conserves');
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
  // The same packet with a hold withholds all three: an unpaired credit back
  // into Bills from an unknown card (an unpaired card credit alone is now To
  // confirm, lead dispatch 2026-11-18).
  const held = run(world([['card', 80, null, 'purchase'], ['bills', -80, null, 'cash']]));
  assert.equal(held.coverage.status, 'unavailable', 'the credit into Bills withholds coverage');
  const heldPacket = Assistant.buildPacket({ data: held.observed.data, periods: null, questionsMarkdown: '' });
  assert.equal(heldPacket.forecast.status, 'unavailable');
  assert.equal(heldPacket.current.spendableHouseholdCash.value, null);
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
  assert.equal(paydownGroupedRefund.period.stackSummary.credit.lines.find(l => l.id === 'mbna').paidBack.amount, 0,
    'paydown grouped refund: Credit Paid back stays 0');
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
  assert.equal(paydownStandaloneParent.period.stackSummary.credit.lines.find(l => l.id === 'mbna').paidBack.amount, 0,
    'paydown standalone group parent: Credit Paid back stays 0');
  const spendingStandaloneParent = run(world([['bills', 10, null, 'cash'],
    ['card', -10, null, 'credit', { payee: 'PAYMENT RECEIVED', is_group_parent: true }]]));
  assert.equal(spendingStandaloneParent.coverage.status, 'ready', 'spending standalone group parent: coverage ready');
  assert.equal(spendingStandaloneParent.coverage.estimateBasis, 'card-coverage-rows-unconfirmed',
    'spending standalone group parent: destination and credit purpose stay unconfirmed');
  assert.equal(spendingStandaloneParent.coverage.payments.length, 0, 'spending standalone group parent: no payment paired');
  assert.equal(spendingStandaloneParent.period.stackSummary.credit.lines.find(l => l.id === 'travelvisa').paidBack.amount, 0,
    'spending standalone group parent: Credit Paid back stays 0');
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
  ready(twoChildSpendingGroup, 0, 'verified group covers the purchase and the minimum');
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
  // The same row beside an unscoped failure (a credit into Bills from no known card) still withholds everything.
  withheld(run(mbna([['card', 30, null, 'purchase'], ['bills', -20, null, 'cash']])), 'coverage-payment-destination-unconfirmed',
    'an unscoped failure still withholds the whole coverage');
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
  assert.equal(paired.coverage.reservedCash, 0);
  assert.equal(paired.period.billsAccountPeriodBalance.amount, 405, 'Bills protection for the purchases released once; the minimum a Savings payment never meets is still deducted (#1916)');
}
// 16. Use the actual request start to cut the invented posted ledger. Card
// coverage needs the opening day, while payday cash needs the day after it.
// A shared opening can use the same bounded read without giving older card
// openings a longer independent lookback.
{
  const O = require('../scripts/provider-observe');
  const F = require('../public/forecast');
  const OPENING = '2026-09-18';
  const PURCHASE = [['card', 80, OPENING, 'purchase']];
  let checks = 0;
  const check = (cond, msg) => { assert.ok(cond, msg); checks++; };

  function plusDays(iso, n) {
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + n)).toISOString().slice(0, 10);
  }

  function observe(day, { cashOpening = OPENING, suppliedStart, confirmed = true, postedPayroll = false } = {}) {
    const asOf = plusDays(OPENING, day);
    const x = world(PURCHASE, { asOf });
    if (cashOpening) x.data.plan.opening.asOf = cashOpening;
    else delete x.data.plan.opening;
    x.data.plan.cardPurchaseCoverage.opening.confirmed = confirmed;
    if (postedPayroll) {
      x.identity = { rules: [{ eventId: 'payroll', payeePattern: 'Invented payroll',
        atlasAccountId: 'chequing-a', direction: 'credit' }] };
      const payday = plusDays(OPENING, 14 * Math.floor(day / 14));
      x.payload.transactions.push({ id: 10000, account_id: 3001, date: payday, amount: -1000,
        payee: 'Invented payroll', category_name: 'Income', is_pending: false, status: 'reviewed', currency: 'cad' });
      x.payload.accounts[0].balance += 1000;
    }
    const now = x.payload.fetchedAt;
    const days = O.postedHistoryDaysForCarriedSettlement({ now, plan: x.data.plan, debts: x.data.debts });
    const derivedStart = O.lunchMoneyTransactionsUrl(now, days).startDate;
    const start = suppliedStart || derivedStart;
    x.payload.transactionWindow.startDate = start;
    x.payload.transactions = x.payload.transactions.filter(row => row.date >= start);
    return { days, derivedStart, rows: x.payload.transactions.length, ...run(x) };
  }

  const issues = result => (result.coverage.issues || []).map(row => row.code);
  const ready = result => result.coverage.status === 'ready' && issues(result).length === 0
    && result.coverage.reservedCash === 80 && result.rows === 1 && !result.advice.cardCoverageUnavailable;
  const missing = result => result.coverage.status === 'unavailable' && result.coverage.reservedCash === null
    && result.rows === 0 && issues(result).join() === 'coverage-history-incomplete';
  check(plusDays(OPENING, 120) === '2027-01-16' && plusDays(OPENING, 121) === '2027-01-17', 'handoff dates');
  check(O.RECONCILE_HISTORY_DAYS === 120 && O.CASH_OPENING_HISTORY_DAYS === 366, 'both read caps stay in place');

  for (const day of [0, 60, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 200, 366]) {
    const result = observe(day);
    check(result.derivedStart <= OPENING && result.packet.coverageStart <= OPENING,
      'day ' + day + ': the requested and observed window includes the opening');
    check(ready(result), 'day ' + day + ': the same unpaid 80 is reserved');
    check(result.period?.stackSummary?.cashAssessment?.status === 'covered', 'day ' + day + ': the forecast stays covered');
    if (day >= 119) check(result.days === day, 'day ' + day + ': only the needed span is requested');
  }

  // A posted 1000 pay cheque, 150 Household allowance and 25 current
  // minimum leave 825. The old 80 purchase is still reserved separately.
  for (const day of [119, 120, 121, 122, 200]) {
    const { observed } = observe(day, { postedPayroll: true });
    const data = observed.data;
    const advice = F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, { periods: null }));
    const active = advice.payPeriodViews.find(view => view.role === 'active');
    check(active.stackSummary.surplus.amount === 825, 'day ' + day + ': 1000 - 150 - 25 leaves 825 Surplus');
  }

  const short = observe(121, { suppliedStart: plusDays(OPENING, 1) });
  check(missing(short), 'an actual provider window missing the opening stays incomplete');
  const paidShort = observe(121, { suppliedStart: plusDays(OPENING, 1), postedPayroll: true });
  check(paidShort.period?.stackSummary?.surplus?.reason === 'The card history is incomplete for this period.',
    'a read boundary is not an unmatched purchase');
  check(short.period?.stackSummary?.cashAssessment?.status === 'unknown', 'missing opening history cannot certify cash coverage');

  const olderCard = observe(200, { cashOpening: plusDays(OPENING, 50) });
  check(olderCard.days === 149 && olderCard.derivedStart === plusDays(OPENING, 51) && missing(olderCard),
    'an older card opening does not widen a distinct cash window');
  const earlierCash = observe(200, { cashOpening: plusDays(OPENING, -30) });
  check(earlierCash.days === 229 && ready(earlierCash), 'an independently longer cash window still supplies card history');
  const unconfirmedCard = observe(200, { confirmed: false });
  check(unconfirmedCard.days === 199 && issues(unconfirmedCard).includes('coverage-opening-unconfirmed'),
    'an unconfirmed card opening does not extend the cash window');

  const olderThanBound = observe(367);
  check(olderThanBound.days === 366 && olderThanBound.derivedStart === plusDays(OPENING, 1) && missing(olderThanBound),
    'equal openings past the existing maximum stay incomplete');
  const largeGap = observe(730);
  check(largeGap.days === 366 && missing(largeGap), 'a larger equal-opening gap stays capped and incomplete');
  const cardOnly = observe(121, { cashOpening: null });
  check(cardOnly.days === 120 && missing(cardOnly), 'a standalone card opening retains the 120-day cap');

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
