'use strict';
// Dale's direction (lead dispatch 2026-11-18, stop 2): one card credit whose
// purpose Atlas cannot confirm (a payment or a refund) never takes the plan
// down. A POSTED credit on a mapped card that is neither a ruled refund, a
// ruled TD rewards redemption nor a paired card payment is counted as NEITHER:
// it covers no purchase and pays no minimum, so every card purchase stays
// reserved as if unpaid. A linked refund can release a purchase from the
// reserve and a payment can cover the minimum and purchases. The plan stays
// live, the credit is one "To confirm: was this card credit a payment or a
// refund?" row, and every figure built on the card coverage carries an
// estimated tag (the #1358 machinery). A pending credit, or the credit beside
// any other card issue, withholds exactly as before. Invented numbers only;
// every expected figure is hand-derived.
//
// World (test/fixtures/card-coverage-aggregate-world.js): payday anchor
// 2026-09-18, Bills 500, Travel Visa debt 400, groceries allowance 150, a 25
// Travel Visa minimum due on the as-of 2026-09-20, one 80 grocery purchase on
// Travel Visa. Bills is not touched by the credit, so it stays 500.
//
// Hand-derived, a posted 30 Travel Visa credit described "Invented credit"
// in "Payment, Transfer":
//   degraded (counted as neither): 500 - 80 purchase reserve - 70 groceries
//     left - 25 minimum = 325 available now;
//   truth A, a known non-payment credit (a ruled rewards redemption): the
//     same 325, so the estimate is tight there;
//   truth B, a refund of the grocery purchase: the reserve falls to 50, so
//     500 - 50 - 100 - 25 = 325;
//   a payment can only cover the minimum or a purchase, raising the figure.
// Section 2 also covers a linked refund larger than the purchase, where the from-today remainder
// is capped at the hold:
//   linked 120 refund of the 80 purchase: spent 80 - 120 = -40 on a 150 hold, reserve 0, so the
//     remainder is the hold (150), not 150 + 40 = 190: 500 - 0 - 150 - 25 = 325, the estimate's
//     325 (500 - 80 - 70 - 25): the estimate is tight against this truth, not above it;
//   a smaller linked refund is unchanged: 30 gives spent 50, reserve 50, remainder 100 (500 - 50 -
//     100 - 25 = 325); 80 gives spent 0, reserve 0, remainder 150 (500 - 0 - 150 - 25 = 325).
const assert = require('node:assert/strict');
const { world: aggregateWorld, run } = require('./fixtures/card-coverage-aggregate-world');
const world = (rows, opts) => {
  const w = aggregateWorld(rows, opts);
  // A group parent is a summary, not another bank-side movement.
  const parent = w.payload.transactions.find(tx => tx.id === 991000);
  if (parent) w.payload.accounts.find(account => account.id === parent.account_id).balance -= parent.amount;
  return w;
};

let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };
const BASIS = 'card-credit-purpose-unconfirmed';
const QUESTION = 'To confirm: was this card credit a payment or a refund?';
const transfer = { category_name: 'Payment, Transfer' };
const purchase = ['card', 80, null, 'purchase'];
// The unconfirmed credit, and the same row as each truth.
const unknown = (amount = 30, extra = {}, account = 'card') => [account, -amount, null, 'credit',
  { payee: 'Invented credit', original_name: 'Invented credit', ...transfer, ...extra }];
const asNonPayment = (amount = 30, account = 'card') => [account, -amount, null, 'credit',
  { payee: 'Invented rewards', original_name: 'REWARDS REDEMPTION', ...transfer }];
const refundGroup = ([account, original, date], refund = 30) => [
  [account, original - refund, null, 'purchase', { id: 991000, is_group_parent: true }],
  [account, original, date, 'purchase', { id: 991001, group_parent_id: 991000 }],
  [account, -refund, null, 'refund', { id: 991002, group_parent_id: 991000 }],
];
const secondPurchase = ['card2', 40, null, 'purchase'];
const cashLeg = (amount, extra = {}) => ['bills', amount, null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', ...extra }];
const TRAVEL = 'card payment: Travel Visa ...9999';
const codes = s => (s.coverage.issues || []).map(i => i.code);

// Money-left figures, which must never exceed the truth, and the reserve,
// which must never fall below it.
function moneyLeft(s) {
  const a = s.advice, pa = a.paydayAllocation || {};
  const out = {
    availableNow: s.period.fromTodayFunding.availableNow,
    weeklyCap: pa.weeklyCap, spendPermission: pa.spendPermission, supportedAllowance: pa.supportedAllowance,
    paydayAvailable: pa.available,
    savingsAvailableNow: a.savingsFunding?.period?.availableNow,
  };
  for (const p of a.payPeriodViews.filter(v => v.plannedPeriodClose != null)) out['close@' + p.start] = p.plannedPeriodClose;
  return out;
}
// knownRed: figures checked in test-card-credit-purpose-refund-truth.js, a known red. Every other figure is still held to the truth here.
function checkMoneyLeftBounds(d, t, why, knownRed = []) {
  for (const [k, v] of Object.entries(d)) {
    if (v == null) continue;
    check(t[k] != null, `${why}: ${k} is published in the truth case too`);
    if (knownRed.includes(k)) continue;
    check(v <= t[k] + 1e-9, `${why}: ${k} ${v} <= truth ${t[k]}`);
  }
}
function atMostTruth(degraded, truth, why, knownRed) {
  checkMoneyLeftBounds(moneyLeft(degraded), moneyLeft(truth), why, knownRed);
  check(degraded.coverage.reservedCash >= truth.coverage.reservedCash,
    `${why}: reserve ${degraded.coverage.reservedCash} >= truth ${truth.coverage.reservedCash}`);
}
function tags(advice) {
  const out = {};
  (function walk(o, p) {
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
      if (/(trust|Trust|confidence|Confidence)$/.test(k) && typeof v === 'string') out[p + k] = v;
      if (v && typeof v === 'object') walk(v, p + k + '.');
    }
  })(advice, '');
  return out;
}
const RANK = { estimated: 1, calculated: 2, confirmed: 3, verified: 4 };
// permission: false is the same shape beside a card payment nobody has named: no spending permission (amendment 3.3, 4; ruling D161).
const degradedShape = (s, why, { amount = 30, count = 1, basis = BASIS, permission = true } = {}) => {
  check(s.observed.data.liveOverlay.operatingPlan === 'live', why + ': the plan stays live');
  check(s.coverage.status === 'ready' && codes(s).length === 0, why + ': coverage published, no withholding issue');
  check(s.coverage.trust === 'estimated' && s.coverage.estimateBasis === basis, why + ': coverage is an estimate, basis ' + basis);
  const rows = s.coverage.toConfirm.filter(r => r.basis === BASIS);
  check(rows.length === count && rows.every(r => r.question === QUESTION), why + ': one To-confirm row per credit');
  if (count === 1) check(rows[0].amount === amount && typeof rows[0].onCard === 'string' && rows[0].onCard.length > 0
    && rows[0].fromAccount === undefined, why + ': the row names the amount and the card, no household account');
  check(s.coverage.payments.length === 0 || s.coverage.payments.every(p => p.amount !== amount || p.status !== 'reconciled'),
    why + ': the credit is no payment');
  const f = s.period.fromTodayFunding;
  if (permission) {
    check(f.availableNow != null && f.trust === 'estimated', why + ': available now is published and estimated');
    check(s.period.plannedPeriodClose != null && s.period.plannedPeriodCloseTrust === 'estimated', why + ': the close is estimated');
  } else {
    check(f.availableNow === null && f.reason === 'Card payments to match', why + ': available now is blank and says why');
    check(s.period.plannedPeriodClose === null, why + ': the close is blank');
    check(s.period.stackSummary.surplus.trust === 'estimated', why + ': the Surplus shown beside the blank is an estimate');
  }
  const pa = s.advice.paydayAllocation;
  check(pa.paydayShellTrust.available === 'estimated' && pa.paydayShellTrust.household === 'estimated',
    why + ': payday available and household allowance are estimated');
  check(pa.extraDebt.status === 'unavailable' && pa.extraDebt.allocated == null && pa.movable == null
    && pa.protectedPath.status === 'unavailable', why + ': money-moving proposals still wait');
  // Lead B2 on #1358: every projection walked forward at the (lower) cap is withheld.
  const a = s.advice;
  check(a.sim.endingSurplus === null && a.sim.extraDebtCapacity === null, why + ': the walk\'s surplus and debt capacity are withheld');
  check(a.planSpendPaydayFunding.status === 'unavailable' && a.planSpendPaydayFunding.paydays.length === 0,
    why + ': the payday funding schedule is withheld');
};

console.log('1. The case: one posted 30 Travel Visa credit of unknown purpose');
const degraded = run(world([purchase, unknown()]));
degradedShape(degraded, 'unknown credit');
check(degraded.period.fromTodayFunding.availableNow === 325, 'available now is the hand-derived 325 (got '
  + degraded.period.fromTodayFunding.availableNow + ')');
check(degraded.coverage.reservedCash === 80, 'the 80 purchase stays reserved as if unpaid');
check(degraded.period.householdBudget[0].spent === 80, 'groceries spent stays 80: the credit is no refund');
check(/neither/.test(degraded.coverage.estimateReason) && /neither/.test(degraded.period.plannedPeriodCloseReason || ''),
  'the coverage and the close each say the credit is counted as neither');

console.log('2. Credit-purpose bounds and the oversize linked refund');
{
  const nonPayment = run(world([purchase, asNonPayment()]));
  check(nonPayment.coverage.status === 'ready' && nonPayment.coverage.trust === undefined
    && nonPayment.period.fromTodayFunding.availableNow === 325, 'truth A (a known non-payment credit): 325, calculated');
  atMostTruth(degraded, nonPayment, 'vs truth A (non-payment)');
  check(JSON.stringify(moneyLeft(degraded)) === JSON.stringify(moneyLeft(nonPayment)),
    'the estimate equals the non-payment truth: tight there');
  const refund = run(world(refundGroup(purchase)));
  check(refund.coverage.status === 'ready' && refund.coverage.trust === undefined && refund.coverage.reservedCash === 50
    && refund.period.fromTodayFunding.availableNow === 325, 'a linked refund reduces spent and reserve together: 50 reserved, 325 available');
  atMostTruth(degraded, refund, 'vs truth B (refund)');
  const unidentified = run(world([purchase, unknown(120)]));
  const standalone = run(world([purchase, ['card', -120, null, 'refund']]));
  assert.equal(standalone.coverage.reservedCash, 80);
  atMostTruth(unidentified, standalone, '120 credit vs standalone refund', ['availableNow', 'close@2026-09-18', 'close@2026-10-02']);
  atMostTruth(unidentified, run(world([purchase, asNonPayment(120)])), '120 credit vs non-payment');

  // Excess is excluded after the refund caps at the proved original.
  const linked120 = run(world(refundGroup(purchase, 120)));
  assert.deepEqual([linked120.period.householdBudget[0].spent, linked120.period.householdBudget[0].hold], [0, 150]);
  assert.deepEqual([unidentified.period.fromTodayFunding.availableNow, linked120.period.fromTodayFunding.availableNow,
    unidentified.coverage.reservedCash, linked120.coverage.reservedCash], [325, 325, 80, 0],
  'unidentified vs linked 120: available cash (hand-derived 325 each) and reserve');
  atMostTruth(unidentified, linked120, '120 credit vs linked refund', ['close@2026-09-18', 'close@2026-10-02']);
  // Control: a refund no larger than the purchase leaves the remainder as hold - spent, as before.
  for (const [amount, spent, reserve] of [[30, 50, 50], [80, 0, 0]]) {
    const normal = run(world(refundGroup(purchase, amount)));
    assert.deepEqual([normal.period.householdBudget[0].spent, normal.coverage.reservedCash,
      normal.period.fromTodayFunding.availableNow], [spent, reserve, 500 - reserve - (150 - spent) - 25],
    'a linked ' + amount + ' refund: remainder hold - spent, available 500 - reserve - remainder - 25');
    checks++;
  }
  const later = run(world([purchase, unknown()], { minimumDate: '2026-09-28' }));
  degradedShape(later, 'minimum due later');
  atMostTruth(later, run(world(refundGroup(purchase), { minimumDate: '2026-09-28' })), 'minimum later vs refund');
}

console.log('2b. The from-today remainder of a row is never below nothing and never above its hold');
{
  // Direct unit check of heldRemainder (not exported: read its source and evaluate it).
  const { readForecastSource } = require('./lib/engine-source');
  const src = readForecastSource();
  const m = /function heldRemainder\(row\) \{[\s\S]*?\n  \}/.exec(src);
  assert.ok(m, 'heldRemainder is found in forecast.js');
  // heldRemainder reads a row's own count through householdRowSpent (public/forecast-ledger-reading.js); evaluate both.
  const h = /function householdRowSpent\(row\) \{[\s\S]*?\n  \}/.exec(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'forecast-ledger-reading.js'), 'utf8').replace(/\r\n/g, '\n'));
  assert.ok(h, 'householdRowSpent is found in forecast-ledger-reading.js');
  const heldRemainder = new Function(h[0] + '\n' + m[0] + '; return heldRemainder;')();
  // A row's Spent can show a purchase another row counts (#1760): the remainder uses what the row counts itself, and an
  // Unknown Spent is never read as 0 beyond the hold.
  assert.equal(heldRemainder({ hold: 150, spent: 46, spentCountedElsewhere: 17 }), 121);
  checks++;
  // [hold, spent, remainder], each worked by hand: the remainder is hold - spent, floored at 0, capped at the hold.
  for (const [hold, spent, want] of [[150, 80, 70], [150, 0, 150], [150, 150, 0], [150, 200, 0], [150, -40, 150], [150, -25, 150],
    [-40, -40, 0], [-40, 0, 0], [-40, 10, 0], [0, 0, 0], [0, -5, 0]]) {
    assert.equal(heldRemainder({ hold, spent }), want, 'heldRemainder(hold ' + hold + ', spent ' + spent + ') is ' + want);
    checks++;
  }
  // Reviewer probe (#1623, Muse 7132510291): Fuel holds 150 untouched; Groceries has an explicit $0 monthly target, so
  // it has no row of its own and its purchase 80 and linked refund 120 join Other spending, whose net is -40.
  // That row holds nothing; Fuel still holds 150 and the unrelated card purchase remains reserved.
  const probeEdit = x => { x.data.plan.budget.categories = [
    { id: 'fuel', label: 'Fuel', class: 'essential', plannedPayday: 150, plannedWeekly: 75, confidence: 'confirmed' },
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedMonthly: 0, confidence: 'confirmed' }]; };
  const rows = s => s.period.householdBudget.map(r => [r.id, r.hold, r.spent]);
  // One pot (amendment 3.7): what Other spends comes out of the 150 planned, so Fuel holds only the rest of it. With the 80 bought:
  // Fuel 150 - 80 = 70, and 500 - 25 minimum - max(150, 80) = 325 (it was 245). With 30 refunded, 50 is spent: Fuel 100, and
  // 500 - 25 - max(150, 50) = 325 (it was 275).
  const noRefund = run(world([purchase], { edit: probeEdit }));
  assert.deepEqual(rows(noRefund), [['fuel', 70, 0], ['other-spending', 80, 80]]);
  assert.deepEqual([noRefund.coverage.reservedCash, noRefund.period.fromTodayFunding.availableNow], [80, 325],
    'the purchase alone: 500 - 25 - max(150, 80) = 325');
  const small = run(world(refundGroup(purchase, 30), { edit: probeEdit }));
  assert.deepEqual(rows(small), [['fuel', 100, 0], ['other-spending', 50, 50]]);
  assert.deepEqual([small.coverage.reservedCash, small.period.fromTodayFunding.availableNow], [50, 325],
    'a refund of 30: 500 - 25 - max(150, 50) = 325');
  // A proved earlier original allows the refund to exceed this period's
  // unrelated purchase without reducing the latter's card reserve.
  const probe = run(world([purchase, ...refundGroup(['card', 120, '2026-09-19', 'purchase'], 120)],
    { asOf: '2026-10-04', edit: probeEdit }));
  // RE-POINT (#2624, one pot): max(150 planned, 80 - 120 spent) = 150 is held in all, so Other holds 0; it read -40, 40 too little.
  assert.deepEqual(rows(probe), [['fuel', 150, 0], ['other-spending', 0, -40]]);
  assert.deepEqual([probe.coverage.reservedCash, probe.period.fromTodayFunding.availableNow], [80, 245],
    'a prior refund does not release the current purchase: 500 - 80 - 150 - 25 = 245');
  checks += 6;
}

console.log('3. Same class, other shapes');
{
  degradedShape(run(world([purchase, unknown(20), unknown(10)])), 'two unknown credits', { count: 2 });
  // On the second card: its own purchase stays reserved too.
  const two = run(world([purchase, ['card2', 40, null, 'purchase'], unknown(30, {}, 'card2')], { twoCards: true }));
  degradedShape(two, 'a credit on the second card');
  check(two.coverage.reservedCash === 120, 'both purchases stay reserved (80 + 40)');
  atMostTruth(two, run(world([purchase, ...refundGroup(secondPurchase)], { twoCards: true })),
    'second card vs refund');
  // Beside an unconfirmed payment destination (#1358): both are To confirm,
  // under the combined basis. The 105 nobody has named comes off Surplus once and gives no permission (amendment 3.3, 1, 2 and 4):
  // 1000 - 150 - 105 = 745, the 25 minimum inside the 80 bought (amendment 3.8). Available now was 395 - 80 - 70 - 25 = 220.
  const both = run(world([purchase, cashLeg(105), unknown()]));
  degradedShape(both, 'beside an unconfirmed payment', { basis: 'card-coverage-rows-unconfirmed', permission: false });
  check(both.coverage.toConfirm.length === 2 && both.coverage.toConfirm.some(r => r.basis === 'card-payment-destination-unconfirmed'),
    'two rows: the payment and the credit');
  check(both.period.stackSummary.surplus.amount === 745, 'Surplus 1000 - 150 - 105 = 745 (got ' + both.period.stackSummary.surplus.amount + ')');
  atMostTruth(both, run(world([...refundGroup(purchase), cashLeg(105, { notes: TRAVEL })])), 'both vs paid Travel Visa and a refund');
  atMostTruth(both, run(world([purchase, cashLeg(105, { notes: TRAVEL }), asNonPayment()])), 'both vs paid Travel Visa, non-payment');
  // A reserve-Savings world: savings planning is estimated, no money movement.
  const reserveWorld = run(world([purchase, unknown()], { reserveSavings: true, savingsOpening: 300 }));
  degradedShape(reserveWorld, 'reserve Savings world');
  check(reserveWorld.advice.savingsFunding.period.trust === 'estimated'
    && reserveWorld.advice.savingsFunding.moneyMovementPermission === 'not-granted',
  'Savings planning is estimated and grants no money movement');
  atMostTruth(reserveWorld, run(world(refundGroup(purchase), { reserveSavings: true, savingsOpening: 300 })), 'reserve world vs refund');
}

console.log('4. Still withheld, exactly as before');
{
  const pending = run(world([purchase, unknown(30, { is_pending: true })]));
  check(pending.coverage.status === 'unavailable' && pending.coverage.trust === undefined
    && codes(pending).includes('coverage-payment-or-credit-purpose-unconfirmed'), 'a pending credit still withholds');
  check(pending.period.fromTodayFunding.availableNow === null, 'and available now stays withheld');
  const other = run(world([purchase, unknown(), ['card', 30, null, 'purchase', { is_pending: null }]]));
  check(other.coverage.status === 'unavailable' && codes(other).includes('coverage-payment-or-credit-purpose-unconfirmed')
    && codes(other).length > 1 && other.coverage.trust === undefined, 'beside another card issue: withheld, both listed');
  // Beside an issue that still withholds (an unpaired credit back into Weekly),
  // both codes are listed and nothing is estimated.
  // Named limit, not the rule: amendment 3.3 says one unsorted item does not withhold Surplus. When a credit into Weekly
  // stops withholding, give this check another real hold.
  const intoWeekly = run(world([purchase, ['weekly', -105, null, 'cash'], unknown()]));
  check(intoWeekly.coverage.status === 'unavailable' && codes(intoWeekly).includes('coverage-payment-or-credit-purpose-unconfirmed')
    && codes(intoWeekly).includes('coverage-payment-destination-unconfirmed') && intoWeekly.coverage.toConfirm === undefined,
  'beside a credit into Weekly: withheld, both listed, no To-confirm rows');
}

console.log('5. Resolves exactly as today');
{
  const ruled = run(world([purchase, asNonPayment()]));
  // #1573 (lead, 2026-11-23): this world gives no card ledger evidence, so each card's charges already counted above
  // are unread and its target is a fall-back: the remainder is an estimate. Toward caution only. 'card-coverage' means a
  // card payment to confirm, and there is none here, so no cause is published (lead, 2026-11-23).
  check(ruled.coverage.toConfirm === undefined && ruled.coverage.trust === undefined
    && ruled.period.fromTodayFunding.trust === 'estimated' && ruled.period.fromTodayFunding.estimateCause === undefined,
    'a ruled non-payment credit: no To-confirm row, coverage calculated; available now estimated by the card targets, with no card-payment cause');
  const refund = run(world(refundGroup(purchase)));
  check(refund.coverage.toConfirm === undefined && refund.coverage.reservedCash === 50, 'a refund: calculated as today');
  const none = run(world([purchase]));
  check(none.coverage.trust === undefined && none.period.fromTodayFunding.availableNow === 325, 'no credit at all: 325, calculated');
  atMostTruth(degraded, none, 'vs no credit');
  const debit = cashLeg(30);
  const unresolved = run(world([purchase, debit, unknown()]));
  const paid = run(world([purchase, debit, ['card', -30, null, 'credit']]));
  // Later than this direction: OD-044 (Dale, 2026-11-25). The same 30 left Bills and lands on exactly this card within a few days, so the
  // credit is that debit's receipt, whatever its text. By hand both are one payment of 30 on the 80 bought: 50 left to pay, Surplus 1,000 - 150.
  check(unresolved.coverage.payments.length === 1 && paid.coverage.payments.length === 1
    && [unresolved, paid].every(s => s.coverage.reservedCash === 50 && s.period.stackSummary.surplus.amount === 850 && s.period.stackSummary.surplus.trust === 'estimated'),
  'an equal debit from Bills names the 30: one payment, 50 left');
  atMostTruth(unresolved, paid, 'same debit and credit amounts, resolved as a payment');
}

console.log('6. No tag moves toward certainty');
{
  // Baseline: today's behaviour, the withheld twin (the same credit pending),
  // which withholds every figure built on card coverage.
  const withheld = run(world([purchase, unknown(30, { is_pending: true })]));
  const resolved = run(world([purchase, asNonPayment()]));
  const td = tags(degraded.advice), tw = tags(withheld.advice), tr = tags(resolved.advice);
  let newlyPublished = 0;
  for (const [k, v] of Object.entries(td)) {
    if (!(v in RANK)) continue;
    if (!(k in tw)) {
      if (!(tr[k] in RANK)) { newlyPublished++; check(v === 'estimated', `${k}: absent today, now ${v} (estimated at most)`); }
      continue;
    }
    if (tw[k] in RANK) check(RANK[v] <= RANK[tw[k]], `${k}: ${v} is no more certain than today's ${tw[k]}`);
    else { newlyPublished++; check(v === 'estimated', `${k}: today ${tw[k]}, now ${v} (estimated at most)`); }
  }
  check(newlyPublished >= 5, `the audit reached the card-dependent figures (${newlyPublished})`);
  // Every tag the estimate carries is no more certain than the resolved truth's.
  for (const [k, v] of Object.entries(td)) if (v in RANK && tr[k] in RANK)
    check(RANK[v] <= RANK[tr[k]], `${k}: ${v} is no more certain than the resolved ${tr[k]}`);
}

console.log('7. The Budget payment section shows the To-confirm row');
{
  const Detail = require('../public/bill-detail');
  const html = Detail.visaPaymentsHtml(degraded.period.visaPaymentBackfill, degraded.period.cardPurchaseCoverage);
  check((html.match(/data-card-payment-to-confirm-row/g) || []).length === 1, 'one To-confirm row on the page');
  check(html.includes(QUESTION) && html.includes('2026-09-20') && html.includes('$30.00') && / · on [^<]+</.test(html)
    && !html.includes(' · from '), 'it shows the question, date, amount and the card, not a household account');
  check(html.includes('it counts toward no card, so card purchases stay set aside.'), 'the row explains why card purchases stay set aside');
  check(!/≈|\bestimat(?:e|ed|es)\b/i.test(html.replace(/<[^>]*>/g, ' ')), 'the row prints no estimate mark or wording');
  check(/data-card-payment-to-confirm data-trust="estimated"/.test(html), 'the block retains its internal trust');
  const planted = { ...degraded.period.cardPurchaseCoverage, toConfirm: [{ basis: BASIS, question: '<img src=x onerror=alert(1)>',
    date: '2026-09-20', amount: 30, onCard: '<b>x</b>' }] };
  const escaped = Detail.visaPaymentsHtml([], planted);
  check(!escaped.includes('<img') && !escaped.includes('<b>') && escaped.includes('&lt;img') && escaped.includes('&lt;b&gt;'),
    'every printed string, the card name included, is escaped');
  const both = run(world([purchase, cashLeg(105), unknown()]));
  const bothHtml = Detail.visaPaymentsHtml(both.period.visaPaymentBackfill, both.period.cardPurchaseCoverage);
  check((bothHtml.match(/data-card-payment-to-confirm-row/g) || []).length === 2 && bothHtml.includes('from Bills')
    && bothHtml.includes(QUESTION), 'beside a payment: two rows, each in its own words');
  const ruled = run(world([purchase, asNonPayment()]));
  check(!/data-card-payment-to-confirm/.test(Detail.visaPaymentsHtml(ruled.period.visaPaymentBackfill, ruled.period.cardPurchaseCoverage)),
    'once its purpose is known, no To-confirm row');
}

console.log('8. The assistant packet: forward walks withheld, the rest estimated, this basis named');
{
  const Live = require('../scripts/live-plan');
  const Assistant = require('../scripts/assistant-packet');
  const packetOf = rows => Assistant.buildPacket({ data: Live.fromObservation(world(rows)).data, periods: null, questionsMarkdown: '' });
  const p = packetOf([purchase, unknown()]);
  const est = o => o && o.cardCoverageEstimate && o.cardCoverageEstimate.basis === BASIS
    && o.cardCoverageEstimate.toConfirmCount === 1 && /neither/.test(o.cardCoverageEstimate.reason);
  check(p.forecast.horizon.minBalance === null && p.forecast.horizon.minDate === null, 'the projected low point is withheld');
  check(p.forecast.facilityCrossings.status === 'unavailable' && est(p.forecast.facilityCrossings), 'facility crossings are withheld');
  check(p.forecast.trust === 'estimated' && est(p.forecast), 'the forecast block is estimated, this basis named');
  check(p.forecast.currentPeriodAction.trust === 'estimated', 'currentPeriodAction is tagged estimated');
  check(!JSON.stringify(p).includes('Invented credit') && !/coverageRef/.test(JSON.stringify(p.forecast)),
    'no provider description or reference reaches the packet');
  const flat = (o, pre = '', m = {}) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
    if (v === null || typeof v !== 'object') m[pre + k] = v; else flat(v, pre + k + '.', m); } return m; };
  const fd = flat(p), fw = flat(packetOf([purchase, unknown(30, { is_pending: true })]));
  let graded = 0;
  for (const [k, v] of Object.entries(fd)) {
    if (!/(trust|Trust)$/.test(k) || !(v in RANK)) continue;
    if (fw[k] in RANK) check(RANK[v] <= RANK[fw[k]], `packet ${k}: ${v} no more certain than today's ${fw[k]}`);
    else { graded++; check(v === 'estimated', `packet ${k}: today ${fw[k]}, now ${v} (estimated at most)`); }
  }
  check(graded >= 3, `the packet audit reached the newly published sections (${graded})`);
  const grocerySpent = packet => packet.actuals.currentPeriodCategories.find(row => row.id === 'groceries')?.spent;
  assert.equal(grocerySpent(p), 80, 'the unresolved credit does not reduce grocery spending');
  for (const [truthRows, expectedSpent] of [
    [refundGroup(purchase), 50],
    [[purchase, asNonPayment()], 80],
  ]) {
    const truth = packetOf(truthRows);
    assert.equal(grocerySpent(truth), expectedSpent, 'the grocery row reflects the resolved ledger');
    const ft = flat(truth);
    for (const [k, v] of Object.entries(fd)) {
      if (typeof v !== 'number' || typeof ft[k] !== 'number' || /At$|asOf|Count$|days|Days/i.test(k)) continue;
      // What a bill row still owes may only be overstated (H2-9: a covered minimum owes 0 in the truth).
      if (/^forecast\.currentPeriodAction\.bills\.\d+\.remaining$/.test(k)) { check(v >= ft[k] - 0.005, `packet ${k}: ${v} >= truth ${ft[k]}`); continue; }
      // A confirmed refund can lower net spending. The unresolved row keeps the purchase counted.
      if (/^actuals\.currentPeriodCategories\.\d+\.spent$/.test(k)) {
        check(v >= ft[k] - 0.005, `packet ${k}: ${v} >= truth ${ft[k]}`);
        continue;
      }
      check(v <= ft[k] + 0.005, `packet ${k}: ${v} <= truth ${ft[k]}`);
    }
  }
  const combined = packetOf([purchase, cashLeg(105), unknown()]);
  check(combined.forecast.cardCoverageEstimate.basis === 'card-coverage-rows-unconfirmed'
    && combined.forecast.cardCoverageEstimate.toConfirmCount === 2, 'beside a payment: the combined basis and two rows');
}

console.log('9. Every published figure on the cautious side of the truth');
{
  const Live = require('../scripts/live-plan');
  const Snapshot = require('../scripts/figures-snapshot');
  const snapOf = (rows, opts) => { const o = Live.fromObservation(world(rows, opts)); return Snapshot.buildFiguresSnapshot(o.data, o.data.periods || null); };
  // Higher is the cautious direction for these: what is still owed or reserved.
  const CAUTIOUS = [/^totals\.obligations$/, /^payday\.obligations$/, /^period\.[^.]+\.remainingBills$/,
    /reserve/i, /[Rr]equired/, /[Ss]hortfall/,
    /[Cc]onsumerDebt/, /^balance\.debts$/, /^revolving\.[^.]+\.(posted|used)$/,
    /^period\.[^.]+\.stackLine\.[^.]+\.stillToPayBack$/];
  // The single named pre-existing exception (#1358, lead's call): the Plan
  // tab's raw walk, drawn only inside the hidden, inert #road-ahead (#1365).
  const MIN_CAUTIOUS = 20;
  const RAW_WALK = [/^plan\.endingCash$/, /^plan\.lowestCash$/, /^plan\.bindingBalance$/];
  const compare = (degradedRows, truthRows, opts, why) => {
    const d = snapOf(degradedRows, opts), t = snapOf(truthRows, opts);
    let compared = 0, cautious = 0;
    for (const [k, v] of Object.entries(d)) {
      if (typeof v !== 'number' || typeof t[k] !== 'number') continue;
      if (RAW_WALK.some(re => re.test(k))) continue;
      // What is still owed or reserved may only be overstated.
      if (CAUTIOUS.some(re => re.test(k))) {
        cautious++;
        check(v >= t[k] - 0.005, `${why}: published ${k} ${v} >= truth ${t[k]}`);
        continue;
      }
      compared++;
      check(v <= t[k] + 0.005, `${why}: published ${k} ${v} <= truth ${t[k]}`);
    }
    check(compared >= 20, `${why}: compared ${compared} published figures`);
    check(cautious >= MIN_CAUTIOUS, `${why}: compared ${cautious} cautious figures`);
  };
  compare([purchase, unknown()], [purchase, asNonPayment()], {}, 'vs non-payment');
  compare([purchase, unknown()], refundGroup(purchase), {}, 'vs refund');
  const two = [purchase, ['card2', 40, null, 'purchase']];
  compare([...two, unknown(30, {}, 'card2')], [purchase, ...refundGroup(secondPurchase)], { twoCards: true }, 'second card vs refund');
  compare([purchase, cashLeg(105), unknown()], [...refundGroup(purchase), cashLeg(105, { notes: TRAVEL })], {}, 'combined vs paid and refund');
}

console.log('10. The operating answer names the estimate on its spending permission');
{
  const Live = require('../scripts/live-plan');
  const OA = require('../scripts/operating-answer');
  const answer = OA.fromRefreshedState(Live.fromObservation(world([purchase, unknown()])).data, { mode: 'live-overlay' });
  const permission = answer.currentSpendingPermission;
  check(permission && permission.trust === 'estimated' && permission.estimateBasis === BASIS
    && permission.toConfirmCount === 1, 'currentSpendingPermission is tagged estimated with its basis and count');
  const resolved = OA.fromRefreshedState(Live.fromObservation(world([purchase, asNonPayment()])).data, { mode: 'live-overlay' });
  check(resolved.currentSpendingPermission.trust === undefined, 'resolved: no estimate tag, as today');
}

console.log(`\nAll card-credit purpose estimate checks passed (${checks}).`);
