'use strict';
// A "card payment: <card>" note alone names the card (lead dispatch; census
// rank 1). A posted household-cash TD "TFR-TO C/C" debit whose note names
// exactly one card in the fixed name table (#1275/#1277) is a payment to that
// card even when the card's own "PAYMENT - THANK YOU" credit is not (yet) in
// the feed. It covers that card once. If the credit is there, the two pair
// once, as before. A missing, unknown or two-card note behaves as today.
// Invented numbers only; every expected figure is written from the rule by hand.
//
// World (test/fixtures/card-coverage-aggregate-world.js): payday anchor
// 2026-09-18, Bills 500, Travel Visa debt 400, groceries allowance 150, a 25
// Travel Visa minimum due on the as-of 2026-09-20, one 80 card purchase.
//
// Hand-derived for a 105 Bills -> Travel Visa payment: the 25 minimum is
// covered first, then the 80 purchase; reserve 0; Bills observed
// 500 - 105 = 395; available now = 395 - 0 (covered minimum) - 70 (groceries
// left, 150 - 80) - 0 (reserve) = 325. Exactly one payment.
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

const transfer = { category_name: 'Transfer' };
const purchase = ['card', 80, null, 'purchase'];
const cashLeg = (amount, extra = {}) => ['bills', amount, null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', ...transfer, ...extra }];
const cardCredit = (amount, extra = {}) => ['card', -amount, null, 'credit',
  { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer, ...extra }];
const TRAVEL = 'card payment: Travel Visa ...9999';
const CASHBACK = 'card payment: TD Cash Back Visa ...8888';
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };
const issues = s => (s.coverage.issues || []).map(i => i.code);
const ready = (s, why) => check(s.coverage.status === 'ready', why + ': ' + JSON.stringify(s.coverage.issues));
const withheld = (s, code, why) => {
  check(s.coverage.status === 'unavailable', why + ': withheld');
  check(s.coverage.reservedCash === null, why + ': no reserve claim');
  check(s.period.fromTodayFunding.availableNow === null, why + ': no available-cash claim');
  check(issues(s).includes(code), why + ': ' + code + ' in ' + JSON.stringify(issues(s)));
};
const travelPaidOnce = (s, why) => {
  ready(s, why);
  check(s.coverage.reservedCash === 0, why + ': reserve 0');
  check(s.coverage.payments.length === 1, why + ': exactly one payment (got ' + s.coverage.payments.length + ')');
  const p = s.coverage.payments[0];
  check(p.minimumPayment === 25 && p.backfill === 80 && p.cardPayment === 0, why + ': minimum 25 first, then the 80 purchase');
  check(s.period.householdBudget[0].spent === 80, why + ': the purchase counts once');
  check(s.period.fromTodayFunding.availableNow === 325, why + ': available now 395 - 0 - 70 - 0 = 325 (got '
    + s.period.fromTodayFunding.availableNow + ')');
  for (const code of ['coverage-payment-destination-unconfirmed', 'coverage-payment-pair-ambiguous']) {
    check(!issues(s).includes(code), why + ': no ' + code);
  }
};

// 1. The note alone: no PAYMENT - THANK YOU credit in the feed.
travelPaidOnce(run(world([purchase, cashLeg(105, { notes: TRAVEL })])), 'note alone, credit absent');
travelPaidOnce(run(world([cashLeg(105, { notes: TRAVEL }), purchase])), 'note alone, other row order');
// 2. The credit appears later: it pairs with the same debit, once, either order.
travelPaidOnce(run(world([purchase, cashLeg(105, { notes: TRAVEL }), cardCredit(105)])), 'note and credit, debit first');
travelPaidOnce(run(world([purchase, cardCredit(105), cashLeg(105, { notes: TRAVEL })])), 'note and credit, credit first');
// 3. A pending card credit keeps its own existing hold (its purpose is
// unconfirmed until it posts); the noted debit itself no longer adds a
// destination issue. Once the credit posts, case 2 applies.
{
  const s = run(world([purchase, cashLeg(105, { notes: TRAVEL }), cardCredit(105, { is_pending: true })]));
  withheld(s, 'coverage-payment-or-credit-purpose-unconfirmed', 'note with a pending credit: the pending credit still withholds');
  check(!issues(s).includes('coverage-payment-destination-unconfirmed'), 'note with a pending credit: the debit has a destination');
}
// 4. Without a valid note (missing, unknown name, two cards, no card named) the
// debit pays no card. Since the lead's 2026-11-18 dispatch (Dale) that degrades
// instead of withholding: the purchase stays reserved, coverage is an estimate,
// and the debit is To confirm (test/test-card-payment-destination-estimate.js).
for (const [name, extra] of [['no note', {}], ['unknown card', { notes: 'card payment: Invented Personal Card ...9999' }],
  ['two cards', { notes: TRAVEL + '; ' + CASHBACK }], ['names no card', { notes: 'Invented memo' }]]) {
  const s = run(world([purchase, cashLeg(105, extra)]));
  check(s.coverage.status === 'ready' && s.coverage.trust === 'estimated', name + ', credit absent: an estimate');
  check(s.coverage.reservedCash === 80 && s.coverage.toConfirm.length === 1, name + ': the purchase stays reserved, one To-confirm row');
  // Amendment 3.3 (4): an unidentified payment gives no permission to spend, so available now is a dash, with its reason. It
  // used to read 395 - 25 - 70 - 80 = 220. Amendment 3.3 (2): the 105 that left Bills comes off Surplus once. By hand: pay 1000 less
  // groceries 150 (the 80 card purchase is inside it, and covers the 25 minimum, Amendment 3.8) less 105 = 745. The minimum stays due.
  const now = s.period.fromTodayFunding;
  check(now.availableNow === null && now.trust === 'unavailable' && now.reason === 'Card payments to match',
    name + ': no permission to spend from an unidentified payment (got ' + now.availableNow + ')');
  check(s.period.stackSummary.surplus.amount === 745 && s.period.stackSummary.surplus.unassignedPayments === 105,
    name + ': Surplus 1000 - 150 - 105 = 745, the unnamed 105 once (got ' + s.period.stackSummary.surplus.amount + ')');
  check(s.period.bills.find(b => b.id === 'travel').status === 'still due', name + ': the minimum is not marked paid');
}
// 5. A pending debit is never a payment by its note: coverage and permissions are those of the same pending debit with no note. Surplus is not
// (Amendment 3.3, from the first pending day by the #2528 ruling; #2518): the noted 105 repays the 80 bought on its card, 1000 - 150 - 25 = 825; the one nobody can name
// comes off in full, once, 1000 - 150 - 105 = 745, and gives no permission to spend.
{
  const noted = run(world([purchase, cashLeg(105, { notes: TRAVEL, is_pending: true })]));
  const plain = run(world([purchase, cashLeg(105, { is_pending: true })]));
  check(noted.coverage.payments.length === 0, 'a pending noted debit pays nothing');
  check(JSON.stringify(noted.coverage.issues) === JSON.stringify(plain.coverage.issues)
    && noted.coverage.reservedCash === plain.coverage.reservedCash
    && (noted.period.fromTodayFunding.availableNow ?? null) === null && (plain.period.fromTodayFunding.availableNow ?? null) === null,
  'a pending noted debit reads exactly as the same debit without a note');
  check(noted.period.stackSummary.surplus.amount === 825 && plain.period.stackSummary.surplus.amount === 745, 'only Surplus tells them apart');
}
// 6. OD-094: the already-qualified, explicit Bills note is the proof, including
// when the bank's transfer description is generic. The issuer mirror cannot add another payment.
{
  const generic = (category, notes = TRAVEL, extra = {}) => ['bills', 105, null, 'cash', {
    payee: 'Invented card payment', category_name: category, notes, ...extra }];
  const mirror = ['card', -105, null, 'credit', { payee: 'Invented issuer receipt', category_name: 'Credit Card Payment' }];
  for (const category of ['Credit Card Payment', 'Transfer']) {
    for (const postedMirror of [[], [mirror]]) {
      const s = run(world([purchase, generic(category), ...postedMirror]));
      travelPaidOnce(s, category + ', exact Bills note' + (postedMirror.length ? ' and later mirror' : ', no mirror'));
      check(s.coverage.trust === (postedMirror.length ? undefined : 'estimated'), category + ': first proof retains its grade');
      if (!postedMirror.length) {
        check(s.advice.paydayAllocation.spendPermission === null, 'unmirrored note cannot authorize spending proposals');
        check(s.period.fromTodayFunding.trust === 'estimated', 'available cash keeps its estimate tag');
        if (category === 'Credit Card Payment') {
          const packet = require('../scripts/assistant-packet').buildPacket({
            data: s.observed.data, periods: { monthly: [] }, questionsMarkdown: '',
          });
          const basis = 'card-bills-note-first-evidence';
          const estimate = packet.forecast.cardCoverageEstimate;
          check(JSON.stringify(estimate) === JSON.stringify({ basis,
            reason: s.coverage.estimateReason, toConfirmCount: 0 }),
          'the packet shares only the closed estimate, not another payment or raw evidence');
        }
      }
    }
  }
  // A separate unresolved cash movement or card credit must stay visible
  // without downgrading the strict first-evidence restriction.
  const unknownDebit = ['bills', 5, null, 'cash', { payee: 'Invented unassigned transfer' }];
  const unknownCredit = ['card2', -5, null, 'refund', { category_name: 'Invented unknown credit' }];
  const noSource = ['card2', -5, null, 'credit', { payee: 'Invented unmatched issuer credit' }];
  for (const [why, unresolved, unresolvedBasis] of [
    ['unassigned Bills debit', unknownDebit, 'card-payment-destination-unconfirmed'],
    ['unexplained issuer credit', unknownCredit, 'card-credit-purpose-unconfirmed'],
    ['issuer credit with no payer', noSource, 'card-payment-source-unconfirmed'],
  ]) {
    const s = run(world([purchase, generic('Credit Card Payment'), unresolved], { twoCards: true }));
    const { paydayAllocation: allocation } = s.advice;
    check(allocation.spendPermission === null && allocation.weeklyCap === null,
      why + ': alongside the note it never authorizes spending (got ' + allocation.spendPermission
      + ' and ' + allocation.weeklyCap + ')');
    const basis = 'card-bills-note-first-evidence';
    check(s.coverage.status === 'ready' && s.coverage.trust === 'estimated' && s.coverage.estimateBasis === basis,
      why + ': the strict estimate still owns the combined deduction');
    check(s.coverage.payments.length === 1 && s.coverage.payments[0].amount === 105
      && s.coverage.payments[0].accountLabel === 'Invented card' && s.coverage.reservedCash === 0,
      why + ': only the named debit is counted, once');
    check(s.coverage.toConfirm.length === 1 && s.coverage.toConfirm[0].basis === unresolvedBasis
      && s.coverage.toConfirm[0].amount === 5, why + ': the independent To-confirm detail remains');
    // Amendment 3.3 (4): beside the unnamed 5 from Bills there is no permission to spend (it read 390 - 70 = 320). An unexplained
    // credit on another card moves no Bills cash: 395 - 70 = 325, as before.
    check(s.period.fromTodayFunding.availableNow === (unresolved === unknownDebit ? null : 325),
      why + ': cash already reflected in the opening is not deducted twice, and an unnamed payment permits nothing');
    // Amendment 3.3 (2): 105 + 5 left Bills, 80 of it already inside groceries. 1000 - 150 - 25 - 5 = 820; without the 5, 825.
    check(s.period.stackSummary.surplus.amount === (unresolved === unknownDebit ? 820 : 825),
      why + ': Surplus takes what left Bills once (got ' + s.period.stackSummary.surplus.amount + ')');
    const packet = require('../scripts/assistant-packet').buildPacket({
      data: s.observed.data, periods: { monthly: [] }, questionsMarkdown: '',
    });
    check(JSON.stringify(packet.forecast.cardCoverageEstimate) === JSON.stringify({ basis,
      reason: s.coverage.estimateReason, toConfirmCount: 1 }),
    why + ': the assistant packet reads both the strict gate and the unresolved count');
  }
  const arrived = run(world([purchase, generic('Credit Card Payment'), unknownDebit, mirror], { twoCards: true }));
  check(arrived.coverage.payments.length === 1 && arrived.coverage.toConfirm.length === 1
    && arrived.coverage.estimateBasis === 'card-payment-destination-unconfirmed',
  'when the linked receiving entry appears, only the unrelated movement still needs confirmation');

  for (const [why, debit] of [
    ['amount-derived note', generic('Credit Card Payment', TRAVEL + ' (by amount)')],
    ['unknown note', generic('Credit Card Payment', 'card payment: Invented unknown card')],
    ['competing notes', generic('Credit Card Payment', TRAVEL + '; ' + CASHBACK)],
    ['pending debit', generic('Credit Card Payment', TRAVEL, { is_pending: true, status: 'pending' })],
    ['non-Bills debit', ['weekly', ...generic('Credit Card Payment').slice(1)]],
  ]) {
    const actual = run(world([purchase, debit]));
    check(actual.coverage.payments.length === 0, why + ' cannot enter the posted note allocation');
  }
}
// 7. Two TD cards. Purchases 80 on Travel Visa and 40 on Cash Back; debits 105
// noted Travel Visa and 40 noted Cash Back, no credits. Hand-derived: Travel
// Visa covers its 25 minimum and the 80; Cash Back covers its 40. Bills
// 500 - 105 - 40 = 355; groceries left 150 - 80 - 40 = 30; available now
// 355 - 0 - 30 - 0 = 325. Two payments, one per card.
{
  const addCashback = x => {
    x.data.debts.push({ id: 'cashback', label: 'Invented Cash Back', structure: 'Revolving', secured: false,
      balance: 0, pending: 0, rate: 0, limit: 1000, statementCloseDay: 17 });
    x.accountMap.mappings.push({ providerAccountId: '3005', canonical: { collection: 'debts', id: 'cashback' },
      atlasRole: 'revolving-credit' });
    x.payload.accounts.push({ ...x.payload.accounts[3], id: 3005, name: 'Invented Cash Back', balance: 40 });
  };
  const rows = order => {
    const base = [purchase, ['card2', 40, null, 'purchase'], cashLeg(105, { notes: TRAVEL }),
      cashLeg(40, { payee: 'CD456 TFR-TO C/C', original_name: 'CD456 TFR-TO C/C', notes: CASHBACK })];
    return order ? base : base.slice().reverse();
  };
  for (const order of [true, false]) {
    const s = run(world(rows(order), { edit: addCashback }));
    const why = 'two TD cards, ' + (order ? 'purchases first' : 'debits first');
    ready(s, why);
    check(s.coverage.reservedCash === 0, why + ': reserve 0');
    // Each payment names its card by accountLabel (the fixture's Travel Visa
    // account is "Invented card"; the added one is "Invented Cash Back").
    const byCard = label => s.coverage.payments.filter(p => p.accountLabel === label);
    check(s.coverage.payments.length === 2, why + ': two payments (got ' + s.coverage.payments.length + ')');
    const total = s.coverage.payments.reduce((a, p) => a + p.minimumPayment + p.backfill + p.cardPayment, 0);
    check(Math.round(total * 100) === 14500, why + ': 105 + 40 = 145 applied once each (got ' + total + ')');
    check(s.period.fromTodayFunding.availableNow === 325, why + ': available now 355 - 0 - 30 - 0 = 325 (got '
      + s.period.fromTodayFunding.availableNow + ')');
    const [travel] = byCard('Invented card'), [cashback] = byCard('Invented Cash Back');
    check(byCard('Invented card').length === 1 && byCard('Invented Cash Back').length === 1,
      why + ': exactly one payment per card (got ' + JSON.stringify(s.coverage.payments.map(p => p.accountLabel)) + ')');
    check(travel && travel.amount === 105 && travel.minimumPayment === 25 && travel.backfill === 80 && travel.cardPayment === 0,
      why + ': Travel Visa takes the 105: minimum 25 first, then its 80 purchase');
    check(cashback && cashback.amount === 40 && cashback.minimumPayment === 0 && cashback.backfill === 40 && cashback.cardPayment === 0,
      why + ': Cash Back takes the 40: its 40 purchase, no minimum');
  }
  // The note pays its named card, not the card on the unrelated receipt. Grok
  // Bot's #1976 ruling keeps that receipt unpaired and the other card reserved.
  {
    const s = run(world([purchase, cashLeg(105, { notes: CASHBACK }), cardCredit(105)], { edit: addCashback }));
    const why = 'note names another card than the credit';
    ready(s, why);
    check(s.coverage.trust === 'estimated' && s.coverage.estimateBasis === 'card-payment-source-unconfirmed',
      why + ': the unrelated receipt has no confirmed source');
    check(s.coverage.payments.length === 1 && s.coverage.payments[0].accountLabel === 'Invented Cash Back'
      && s.coverage.payments[0].amount === 105 && s.coverage.payments[0].status === 'reconciled',
      why + ': the debit pays only its named card, exactly once');
    check(s.coverage.toConfirm.length === 1 && s.coverage.toConfirm[0].basis === 'card-payment-source-unconfirmed'
      && s.coverage.toConfirm[0].onCard === 'Invented card' && s.coverage.toConfirm[0].amount === 105,
      why + ': the other card receipt remains to confirm');
    check(s.coverage.minimumCoverage.length === 1 && s.coverage.minimumCoverage[0].covered === 0
      && s.coverage.minimumCoverage[0].status === 'to-confirm' && s.coverage.reservedCash === 80,
      why + ': the other card minimum is not paid and its purchase stays reserved');
    check(s.period.fromTodayFunding.availableNow === 220 && s.period.fromTodayFunding.trust === 'estimated',
      why + ': available cash remains on the cautious side');
  }
}
// 8. Opening rollover (#1298 review). A noted debit pays its card on the
// debit's own date, so its credit arriving after the opening rolls cannot
// count it again. Run A (as of 10-01, opening 09-18): 80 purchase and the 25
// minimum on 09-20, a 105 noted debit on 10-01 -> one payment, minimum 25 then
// the 80; available now 395 - 0 - 70 - 0 = 325. Run B (as of 10-03, confirmed
// opening 10-02, nothing carried): the credit lands 10-02 and a new 75 purchase
// follows. The 10-01 debit belongs to run A's period: no payment in run B, the
// 75 stays uncovered (reserve 75). Bills 395. The 09-20 minimum belongs to the closed period.
// Groceries left 150 - 75 = 75. Available now is 395 - 75 - 75 = 245.
// Counting the debit again would cover the 75 and overstate it by 75.
{
  const debit = ['bills', 105, '2026-10-01', 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
    ...transfer, notes: TRAVEL }];
  const a = run(world([['card', 80, '2026-09-20', 'purchase'], debit], { asOf: '2026-10-01', minimumDate: '2026-09-20' }));
  ready(a, 'rollover run A');
  check(a.coverage.payments.length === 1 && a.coverage.payments[0].minimumPayment === 25
    && a.coverage.payments[0].backfill === 80, 'rollover run A: the noted debit pays minimum 25 then the 80');
  check(a.period.fromTodayFunding.availableNow === 325, 'rollover run A: available now 325 (got '
    + a.period.fromTodayFunding.availableNow + ')');
  const policy = { rule: 'aggregate-per-card-per-pay-period', opening: { asOf: '2026-10-02', confirmed: true,
    currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } };
  for (const order of [true, false]) {
    const rows = [['card', 80, '2026-09-20', 'purchase'], debit, ['card', -105, '2026-10-02', 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer }],
      ['card', 75, '2026-10-02', 'purchase']];
    const b = run(world(order ? rows : rows.slice().reverse(), { asOf: '2026-10-03', minimumDate: '2026-09-20', policy }));
    const why = 'rollover run B, ' + (order ? 'in order' : 'reversed');
    ready(b, why);
    check(b.coverage.payments.length === 0, why + ': the 10-01 debit is not counted again (got '
      + b.coverage.payments.length + ')');
    check(b.coverage.reservedCash === 75, why + ': the new 75 purchase stays uncovered (got ' + b.coverage.reservedCash + ')');
    check(b.period.fromTodayFunding.availableNow === 245, why + ': available now 395 - 75 - 75 = 245 (got '
      + b.period.fromTodayFunding.availableNow + ')');
  }
}
// 8b. The mirror: the credit posts 10-01, before the opening rolls; the noted
// debit posts 10-02, after. It pays once, in run B's period, by the debit's
// date: the 75 purchase first, 30 to debt; reserve 0; available now
// 395 - 75 (groceries left) - 0 (reserve) = 320.
{
  const policy = { rule: 'aggregate-per-card-per-pay-period', opening: { asOf: '2026-10-02', confirmed: true,
    currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } };
  const b = run(world([['card', -105, '2026-10-01', 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer }],
    ['bills', 105, '2026-10-02', 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', ...transfer, notes: TRAVEL }],
    ['card', 75, '2026-10-02', 'purchase']], { asOf: '2026-10-03', minimumDate: '2026-09-20', policy }));
  ready(b, 'mirror rollover');
  check(b.coverage.payments.length === 1 && b.coverage.payments[0].backfill === 75 && b.coverage.payments[0].cardPayment === 30,
    'mirror rollover: one payment, the 75 purchase then 30 to debt ' + JSON.stringify(b.coverage.payments.map(p => [p.minimumPayment, p.backfill, p.cardPayment])));
  check(b.coverage.reservedCash === 0, 'mirror rollover: reserve 0');
  check(b.period.fromTodayFunding.availableNow === 320, 'mirror rollover: available now 320 (got '
    + b.period.fromTodayFunding.availableNow + ')');
}
// 9. A note naming a card the plan does not map as a revolving card pays
// nothing by its note: TD Personal is in the name table but not this plan.
{
  // It pays no card, so (lead dispatch 2026-11-18) it degrades as a debit with no note.
  // The shared run() now gives every world all five known cards, TD Personal among them, so this case publishes without it.
  const x = world([purchase, cashLeg(105, { notes: 'card payment: TD Personal Credit Card ...7777' })]);
  const { data } = require('../scripts/live-plan').fromObservation(x);
  const debts = require('./lib/invented-card-evidence').withInventedCards(x.asOf, data.debts).filter(card => card.id !== 'tdcc');
  const s = { coverage: require('../public/forecast').recommend(data.plan, x.asOf,
    { debts, currentPeriodActuals: data.liveOverlay.currentPeriodActuals }).cardPurchaseCoverage };
  check(s.coverage.trust === 'estimated' && s.coverage.reservedCash === 80 && s.coverage.toConfirm.length === 1,
    'a note naming an unmapped card pays no card: applied to no card, To confirm');
}

console.log(`  PASS  a "card payment: <card>" note alone names the card (${checks} checks)`);
