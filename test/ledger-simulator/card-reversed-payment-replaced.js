'use strict';

// A card payment the bank reverses cancels exactly the one payment it can be tied to. The minimum it met is open again, a replacement
// settles it once, and nothing else on the page is held. Before this change the reversal row withheld the whole page (Surplus unknown)
// and every payment on that card, the replacement included, read as not paid back.
//
// Invented data only (test/fixtures/card-coverage-aggregate-world, the real observer, the live plan and the served page). Hand arithmetic:
//   the pay period is 2026-09-18..10-01, as of 09-26. Groceries hold 150. Card one's minimum is 160 (due 09-28), card two's 50 (due 09-29).
//   Surplus = 0 - 150 - (160 + 50) = -360, less any cash paid beyond a minimum. A paid minimum stays deducted, so paying it moves nothing.
//   Left after deductions = 1000 pay - 150 - (160 + 50) = 640, less the same cash beyond a minimum.
//   Example: 160 paid, reversed, 160 paid again and 15 more. Paid back = 160 - 160 + 160 + 15 = 175; 15 is beyond the minimum: -375 and 625.
// The payment is cancelled on the bank side only by the bank's own credit. Until that is seen the card reopens the minimum but the cash is
// still gone from Bills, so it comes off both figures once more, beside the minimum: 200 paid and reversed on the card alone leaves
// 640 - 200 = 440 and Surplus -360 - 200 = -560. When the credit arrives they are 640 and -360 again.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const Live = require('../../scripts/live-plan');
const Forecast = require('../../public/forecast');
const { world } = loadWithInventedIdentity('card-coverage-aggregate-world');
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
const { loadStackPage } = require('../lib/budget-page-harness');

const PAID = '2026-09-19', REVERSED = '2026-09-20', PART = '2026-09-21', AGAIN = '2026-09-24', TODAY = '2026-09-26';
const UNRESOLVED = 'coverage-payment-reversal-unresolved';
const sent = (amount, date, from = 'bills') => [from, amount, date, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa' }];
const receipt = (amount, date) => ['card', -amount, date, 'credit',
  { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }];
const pay = (amount, date, from) => [sent(amount, date, from), receipt(amount, date)];
const reversal = (amount, date, extra, account = 'card') => [account, amount, date, 'purchase',
  { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer', ...extra }];
const cashBack = (amount, date, extra) => ['bills', -amount, date, 'cash',
  { payee: 'AB123 PAYMENT REVERSED', original_name: 'AB123 PAYMENT REVERSED', category_name: 'Transfer', ...extra }];
// The two manual cards: a Bills debit that names the card, and no card-side receipt.
const manual = (amount, date, card = 'MBNA') => ['bills', amount, date, 'cash', { payee: card === 'MBNA' ? 'MBNA M/C' : 'CAN TIRE MC',
  original_name: card === 'MBNA' ? 'MBNA M/C' : 'CAN TIRE MC', category_name: 'Credit Card Payment', notes: 'card payment: ' + card }];

async function read(rows, { asOf = TODAY, card = 'travelvisa', payDownOnly, due = '2026-09-28', dueTwo = '2026-09-29', statement = false, second = 'mbna' } = {}) {
  const x = world(rows, { asOf, minimumDate: due, twoCards: true, savingsOpening: 1000, payDownOnly, ...(card === 'travelvisa' ? {} : { card }), edit(example) {
    const plan = example.data.plan, first = plan.obligations[0];
    first.amount = 160;
    plan.obligations.push({ ...first, id: 'second', label: 'Second invented minimum', debtId: second, amount: 50, date: dueTwo });
    // Another household card can stand in for the second one.
    example.data.debts.find(debt => debt.id === 'mbna').id = second;
    example.accountMap.mappings.find(row => row.canonical.id === 'mbna').canonical.id = second;
    if (statement) first.statementOccurrences = [{ scheduledDate: due, dueDate: due, minimum: 160, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }];
    plan.startingCash.breakdown[0].value = 2000;
    example.payload.accounts[0].balance += 1500;
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  const { data } = Live.fromObservation(x);
  withSimulatorCardEvidence(data, Forecast);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const { recommendation } = page.context();
  const view = recommendation.payPeriodViews.find(period => period.role === 'active');
  const coverage = recommendation.cardPurchaseCoverage;
  // The page runs in its own realm: compare plain copies.
  const line = id => JSON.parse(JSON.stringify(view.stackSummary.credit.lines.find(row => row.id === id)));
  // deducted: the 160 minimum and the cash that left Bills for the card beyond it: what the card takes off Surplus (Amendment 3.11).
  const cardFigures = id => ({ paidBack: line(id).paidToward.amount, still: line(id).stillToPayBack.amount,
    covered: line(id).minimumCovered.value, deducted: line(id).deduction.amount });
  return { line, one: cardFigures(card), two: cardFigures(second),
    page: { coverage: coverage.status, issues: Array.from(coverage.issues, row => row.code), surplus: view.stackSummary.surplus.amount, left: view.balanceAfterDeductions },
    held: Array.from(coverage.unconfirmedCards || [], row => [row.cardId, ...row.codes]),
    bills: Object.fromEntries(Array.from(view.bills).filter(row => [second, card].includes(row.debtId) || /minimum/i.test(row.label) || row.id === 'travel')
      .map(row => [row.id === 'second' ? 'two' : 'one', [row.status, row.remaining]])) };
}
const READY = (surplus, left) => ({ coverage: 'ready', issues: [], surplus, left });
const UNPAID_TWO = { paidBack: 0, still: 50, covered: false, deducted: 50 };
// 20 of card two's 50 is paid: 50 - 20 = 30 is still owed, and the whole planned 50 stays deducted.
const PART_TWO = { paidBack: 20, still: 30, covered: false, deducted: 50 };
const same = (r, want, label) => {
  for (const [key, value] of Object.entries(want)) assert.deepEqual(r[key], value, label + ': ' + key);
};

async function proveReversedPaymentReplaced() {
  // However the ledger files the reversal, the figures are the same.
  const filed = { Transfer: { category_name: 'Transfer' }, 'Credit Card Payment': { category_name: 'Credit Card Payment' }, 'no category': { category_name: null } };
  for (const [name, category] of Object.entries(filed)) for (const returned of [true, false]) {
    const gone = returned ? 0 : 160;
    const label = name + (returned ? ', cash back in Bills' : ', cash not back yet');
    const undone = [...pay(160, PAID), reversal(160, REVERSED, category), ...(returned ? [cashBack(160, REVERSED, category)] : [])];
    const example = [...undone, ...pay(160, AGAIN), ...pay(15, AGAIN)];
    // (1) The example, with and without a part payment on the second card.
    same(await read(example), { page: READY(-375 - gone, 625 - gone), held: [], two: UNPAID_TWO,
      one: { paidBack: 175, still: 0, covered: true, deducted: 175 + gone }, bills: { one: ['PAID', 0], two: ['still due', 50] } }, 'example, ' + label);
    same(await read([...example, manual(20, PART)]), { page: READY(-375 - gone, 625 - gone), held: [], two: PART_TWO,
      one: { paidBack: 175, still: 0, covered: true, deducted: 175 + gone }, bills: { one: ['PAID', 0], two: ['still due', 30] } }, 'example and a part-paid second card, ' + label);
    // (2) Reversed and not replaced: nothing is paid back and the whole 160 is owed again. The paid check stays unknown, never paid.
    same(await read([...undone, manual(20, PART)], { asOf: '2026-09-22' }), { page: READY(-360 - gone, 640 - gone), held: [], two: PART_TWO,
      one: { paidBack: 0, still: 160, covered: 'unknown', deducted: 160 + gone }, bills: { one: ['still due', 160], two: ['still due', 30] } }, 'before the replacement, ' + label);
  }

  // The card's own list keeps every movement: 160 sent, 160 returned, 160 sent, 15 sent.
  const listed = (await read([...pay(160, PAID), reversal(160, REVERSED), cashBack(160, REVERSED), ...pay(160, AGAIN), ...pay(15, AGAIN)])).line('travelvisa').activity;
  assert.deepEqual(listed.payments.map(row => row.amount), [160, 160, 15], 'the payments sent');
  assert.deepEqual(listed.cardSide.filter(row => row.kind === 'payment-return').map(row => row.amount), [160], 'and the one that came back');
  assert.deepEqual(listed.charges, [], 'a returned payment is never a charge');

  // (3) A part payment of 100 after the reversal: 160 - 100 = 60 is still owed. The first 160 is not back: -360 - 160 and 640 - 160.
  same(await read([...pay(160, PAID), reversal(160, REVERSED), ...pay(100, AGAIN)]), { page: READY(-520, 480), held: [],
    one: { paidBack: 100, still: 60, covered: 'unknown', deducted: 320 }, bills: { one: ['still due', 60], two: ['still due', 50] } }, 'a smaller replacement');

  // (4) Two equal payments and one reversal: 160 + 160 - 160 = 160. Exactly one is cancelled, whichever days they were sent.
  // On the same day the cash is not back yet: 160 more is gone. On different days it is.
  for (const [label, gone, rows] of [['same day', 160, [...pay(160, PAID), ...pay(160, PAID), reversal(160, REVERSED)]],
    ['different days', 0, [...pay(160, PAID), ...pay(160, AGAIN), reversal(160, '2026-09-25'), cashBack(160, '2026-09-25')]]]) {
    same(await read(rows), { page: READY(-360 - gone, 640 - gone), held: [], two: UNPAID_TWO,
      one: { paidBack: 160, still: 0, covered: true, deducted: 160 + gone }, bills: { one: ['PAID', 0], two: ['still due', 50] } }, 'two equal payments, ' + label);
  }
  // Both reversed: 160 + 160 - 160 - 160 = 0. Neither 160 is back: -360 - 320 and 640 - 320.
  same(await read([...pay(160, PAID), reversal(160, REVERSED), ...pay(160, AGAIN), reversal(160, '2026-09-25')]), { page: READY(-680, 320), held: [],
    one: { paidBack: 0, still: 160, covered: 'unknown', deducted: 480 }, bills: { one: ['still due', 160], two: ['still due', 50] } }, 'both payments reversed');

  // (5) A reversal that ties to no payment holds its own card only. The page, the other card and Surplus stay up, and the minimum is
  // still owed in full: 100 of a 160 payment came back, or money came back that no payment on the page explains.
  const untied = { 'no payment': [reversal(160, REVERSED)], 'a different amount': [...pay(160, PAID), reversal(100, REVERSED)],
    'a different amount, cash back': [...pay(160, PAID), reversal(100, REVERSED), cashBack(100, REVERSED, { category_name: 'Credit Card Payment' })],
    'a reversal before the payment': [reversal(160, PAID), ...pay(160, AGAIN)],
    'two accounts paid the same amount': [...pay(160, PAID), ...pay(160, AGAIN, 'savings'), reversal(160, '2026-09-25')],
    'conflicting evidence': [...pay(160, PAID), reversal(160, REVERSED, { notes: 'Invented question' })] };
  for (const [label, rows] of Object.entries(untied)) {
    const r = await read([...rows, manual(20, PART)]);
    same(r, { held: [['travelvisa', UNRESOLVED]], two: PART_TWO }, label);
    assert.deepEqual([r.page.coverage, r.page.issues], ['ready', []], label + ': the page is not held');
    assert.equal(r.page.surplus, -360, label + ': Surplus is known and no higher');
    assert.equal(r.one.still, null, label + ': no remainder is claimed on the held card');
    assert.equal(r.one.deducted, 160, label + ': the whole minimum stays deducted');
  }
  for (const label of ['no payment', 'a different amount']) {
    assert.deepEqual((await read(untied[label])).bills.one, ['still due', 160], label + ': the minimum is owed in full');
  }

  // The card is held, but only its payments up to the return are in doubt: a payment sent after it stands, on Credit and on Bills alike.
  // Every other case leaves the 160 due on both, so no minimum reads paid from evidence nobody can identify.
  for (const [label, rows] of Object.entries(untied)) {
    const r = await read(rows), stands = label === 'a reversal before the payment';
    assert.deepEqual([r.one.covered === true, r.bills.one], stands ? [true, ['PAID', 0]] : [false, ['still due', 160]], label + ': Credit and Bills agree');
  }
  // An unidentified reversal never raises Surplus. 160 and 15 more were sent: 15 is beyond the minimum, so -360 - 15 = -375 before the
  // reversal of 100 and after it. One payment of 220: 60 beyond, -420. On the manual card the same 15 comes off what is left: 640 - 15 = 625.
  const T = 'Triangle Mastercard', stray = reversal(100, '2026-09-25');
  for (const [label, rows, surplus, left, options] of [['160 and 15', [...pay(160, PAID), ...pay(15, AGAIN)], -375, 625],
    ['one payment of 220', pay(220, PAID), -420, 580],
    ['a manual card', [manual(160, PAID, T), manual(15, AGAIN, T)], -375, 625, { card: 'triangle', payDownOnly: ['triangle', 'mbna'] }]]) {
    assert.deepEqual((await read(rows, options)).page, READY(surplus, left), label + ': before the reversal');
    assert.deepEqual((await read([...rows, stray], options)).page, READY(surplus, left), label + ': an unidentified reversal raises nothing');
  }

  // (6) A refund, a purchase credit and an equal purchase are not reversals: the 160 stays paid back and the minimum stays met.
  const paid = { paidBack: 160, covered: true };
  for (const [label, rows] of [['an equal purchase', [['card', 160, REVERSED, 'purchase']]],
    ['a purchase and its equal refund', [['card', 160, PAID, 'purchase'], ['card', -160, REVERSED, 'refund']]],
    ['a small purchase credit', [['card', 30, PAID, 'purchase'], ['card', -12, REVERSED, 'refund']]]]) {
    const r = await read([...pay(160, PAID), ...rows]);
    assert.deepEqual({ paidBack: r.line('travelvisa').activity.payments.reduce((sum, row) => sum + row.amount, 0), covered: r.one.covered }, paid, label);
    assert.deepEqual(r.bills.one, ['PAID', 0], label + ': the minimum stays paid');
    assert.deepEqual([r.page.coverage, r.held], ['ready', []], label + ': nothing is held');
    assert.equal(r.line('travelvisa').activity.cardSide.some(row => row.kind === 'payment-return'), false, label + ': no return is shown');
  }

  // (7) Paid on the last day of one pay period (10-01), reversed on the first of the next (10-02). The minimum due 10-05 is open again;
  // the 160 sent on 10-06 settles it once and is all that this period paid back. The reversal takes nothing from the new payment.
  const over = [...pay(160, '2026-10-01'), reversal(160, '2026-10-02'), cashBack(160, '2026-10-02')];
  const next = { due: '2026-10-05', dueTwo: '2026-10-12' };
  const open = await read(over, { ...next, asOf: '2026-10-03' });
  same(open, { held: [], bills: { one: ['still due', 160], two: ['still due', 50] } }, 'across the boundary, reversed');
  assert.deepEqual([open.page.coverage, open.one.paidBack, open.one.still], ['ready', 0, 160], 'across the boundary: open in full');
  const settled = await read([...over, ...pay(160, '2026-10-06')], { ...next, asOf: '2026-10-07' });
  same(settled, { held: [], one: { paidBack: 160, still: 0, covered: true, deducted: 160 }, bills: { one: ['PAID', 0], two: ['still due', 50] } }, 'across the boundary, replaced');
  // By 10-07 the expected 1000 has not arrived and counts 0: 0 - 150 - (160 + 50). The replacement is deducted once.
  assert.deepEqual([settled.page.coverage, settled.page.surplus], ['ready', -360], 'across the boundary: the replacement is deducted once');
  assert.equal(open.page.surplus, 640, 'across the boundary: the 1000 pay due 10-02 is still expected: 1000 - 150 - (160 + 50)');
  // A confirmed statement due and paid in the closed period: its reversal reopens it as past due in this one, and the 160 it had
  // stopped deducting is deducted again: 1000 - 150 - (160 + 50) = 640, never the 800 a paid minimum leaves.
  const arrears = await read([...pay(160, '2026-09-30'), reversal(160, '2026-10-02'), cashBack(160, '2026-10-02')],
    { asOf: '2026-10-03', due: '2026-10-01', dueTwo: '2026-10-12', statement: true });
  assert.deepEqual([arrears.one.still, arrears.bills.one], [160, ['still due', 160]], 'a closed period payment reversed: past due in full');
  assert.deepEqual([arrears.page.coverage, arrears.held, arrears.page.surplus], ['ready', [], 640], 'a closed period payment reversed: 160 is owed again');

  // (8) A manual pay-down-only card (new activity there is normally unexpected): the same example gives the same card figures. On such a
  // card the 15 beyond the minimum comes off once (Amendment 3.11), as it does with no reversal: Surplus -360 - 15 = -375, left 625.
  const byHand = [manual(160, PAID, 'Triangle Mastercard'), reversal(160, REVERSED), cashBack(160, REVERSED, { category_name: 'Credit Card Payment' }),
    manual(160, AGAIN, 'Triangle Mastercard'), manual(15, AGAIN, 'Triangle Mastercard'), manual(20, PART)];
  same(await read(byHand, { card: 'triangle', payDownOnly: ['triangle', 'mbna'] }), { page: READY(-375, 625), held: [], two: PART_TWO,
    one: { paidBack: 175, still: 0, covered: true, deducted: 175 }, bills: { one: ['PAID', 0], two: ['still due', 30] } }, 'a manual pay-down card');

  // (9) 200 paid, 40 beyond the minimum: -400 and 600. Then each side of the reversal arrives on its own day.
  const T200 = 'Triangle Mastercard', byName = { card: 'triangle', payDownOnly: ['triangle', 'mbna'] }, owed = ['still due', 160];
  for (const [label, sentRows, options] of [['ordinary card', pay(200, PAID)], ['manual card', [manual(200, PAID, T200)], byName]]) {
    const figures = async rows => { const r = await read([...sentRows, ...rows], options); return [r.page, r.one.paidBack, r.bills.one, r.held]; };
    const cardSide = reversal(200, REVERSED);
    assert.deepEqual(await figures([cardSide]), [READY(-560, 440), 0, owed, []], label + ': reversed on the card side only');
    for (const day of [REVERSED, PART, '2026-09-25']) {
      assert.deepEqual(await figures([cardSide, cashBack(200, day)]), [READY(-360, 640), 0, owed, []], label + ': the bank credit arrives ' + day);
    }
    assert.deepEqual(await figures([cashBack(200, PAID), cardSide]), [READY(-360, 640), 0, owed, []], label + ': the bank credit came first');
    // Not the bank's credit for this payment: another amount, another account, a grocery refund or a transfer in.
    for (const [why, row] of Object.entries({ 'another amount': cashBack(150, REVERSED), 'another account': ['weekly', ...cashBack(200, REVERSED).slice(1)],
      'a refund': ['bills', -200, REVERSED, 'refund'], 'a transfer in': cashBack(200, REVERSED, { payee: 'CD456 TFR-FR 1234', original_name: 'CD456 TFR-FR 1234' }) })) {
      assert.equal((await figures([cardSide, row]))[0].left, 440, label + ': still gone after ' + why);
    }
    // Two payments and two reversals, one credit: one 200 is back and one is not.
    const again = label === 'manual card' ? [manual(200, PAID, T200)] : pay(200, PAID);
    assert.deepEqual(await figures([cardSide, cashBack(200, REVERSED), ...again, cardSide]), [READY(-560, 440), 0, owed, []], label + ': one credit answers one payment');
  }
  // The bank credit alone: the card still shows the 200 paid, so the payment stands and the cash is not counted as back.
  const early = await read([...pay(200, PAID), cashBack(200, REVERSED)]);
  assert.deepEqual([early.page, early.one.paidBack, early.bills.one], [READY(-400, 600), 200, ['PAID', 0]], 'the bank credit before any card reversal');
  console.log('PASS card reversed payment replaced: one payment cancelled, the minimum reopened and settled once, nothing else held');
}

module.exports = { proveReversedPaymentReplaced, read, sent, receipt, reversal };
if (require.main === module) proveReversedPaymentReplaced().catch(error => { console.error(error); process.exit(1); });
