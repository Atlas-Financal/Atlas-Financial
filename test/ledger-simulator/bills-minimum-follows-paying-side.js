'use strict';
// #1982 (owner, Dale 2026-12-01: "Yes on #1982 ... release the minimum and mark it estimated. While the debit is pending,
// keep the cash reserved"; Grok Bot Rule 17 rulings of 2026-12-02). Once a debit has POSTED out of Bills and Credit counts
// it toward the card, Bills must not present the same minimum as still due; a pending payer debit keeps its reserve.
// Invented ledger through the real Stack shell; literal expectations written from the rule. The Bills account's closing
// balance is the independent figure: a released minimum leaves the account once (the debit), never twice.
const assert = require('node:assert/strict');
const { account, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const DAY = 5, SEED = 73, MINIMUM = 20;
const debit = (id, cents, extra = {}) => ({ id, key: 'bills', when: 2, sync: 2, cents, label: 'Payment, Transfer', payee: 'AB123 TFR-TO C/C', ...extra });
const receipt = (id, cents, extra = {}) => ({ id, key: 'card', when: 5, sync: 5, cents: -cents, label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU', ...extra });
async function read(rows, minimum = MINIMUM, twin = false, twinMinimum = minimum) {
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when }));
  const events = [{ start: 2, rows, entries }];
  const input = world(SEED, DAY, events);
  const own = input.data.plan.obligations.find(row => row.id === 'sim-card-minimum');
  own.amount = minimum;
  // A second card with the same minimum due the same day: a debit that fits both fits no single card (OD-044, rule 17).
  if (twin) input.data.plan.obligations.push({ ...JSON.parse(JSON.stringify(own)), id: 'sim-second-minimum', debtId: account.second, amount: twinMinimum });
  const { data, qualified } = await observation(SEED, DAY, events, undefined, input);
  assert.ok(qualified, 'invented ledger qualifies');
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const bill = view.bills.find(row => row.id === 'sim-card-minimum');
  const card = view.stackSummary.credit.lines.find(row => row.id === account.card);
  const other = view.stackSummary.credit.lines.find(row => row.id === account.second);
  const otherBill = view.bills.find(row => row.id === 'sim-second-minimum');
  return { otherPaid: other && other.paidBack.amount, otherCovered: other && other.minimumCovered.value,
    otherDue: otherBill && otherBill.remaining, due: bill.remaining, paid: card.paidBack.amount, paidTrust: card.paidBack.trust,
    covered: card.minimumCovered.value, close: view.billsAccountPeriodBalance.amount };
}
async function proveBillsMinimumFollowsPayingSide() {
  const none = await read([]);
  assert.deepEqual([none.due, none.covered], [MINIMUM, false], 'control: no payment, the minimum is due');

  // 1. A posted debit that fits one minimum but carries no note, link or receipt is NOT matched to the card by amount any more
  // (Amendment 3.1-3: amount or date alone proves no destination; 3.3: no minimum marked paid from unidentified
  // evidence; 3.1-3 unidentified payment on no card; TL D5: L15 over OD-044): the card is not paid, the minimum stays held,
  // and the account leaves the 20 once (the debit) with the minimum still reserved, so the close is the unpaid close.
  const inferred = await read([debit(9101, 2000)]);
  assert.deepEqual([inferred.paid, inferred.paidTrust, inferred.covered], [0, 'estimated', false], 'an unnoted debit equal to the minimum pays no card');
  assert.equal(inferred.due, MINIMUM, 'Bills keeps the minimum while nothing proves the payment');
  // The debit has left the account (20) and the minimum stays reserved (20): the close is 20 below the unpaid close, low (safe).
  assert.equal(inferred.close, none.close - 20, 'the debit left the account and the unreleased minimum is still held');
  // Positive control (a note naming the card wins, D5): the same debit noted is Credit's payment at calculated strength, Bills releases
  // the minimum once the debit has posted, and the account still leaves the 20 once.
  const notedOne = await read([debit(9101, 2000, { notes: 'card payment: Travel Visa' })]);
  assert.deepEqual([notedOne.paid, notedOne.paidTrust, notedOne.covered], [20, 'calculated', true], 'a noted debit is counted');
  assert.equal(notedOne.due, 0, 'Bills releases the minimum once the noted debit has posted');
  assert.equal(notedOne.close, none.close, 'the 20 leaves the Bills account once, not twice');

  // 4. A PENDING payer debit keeps its cash reserved and Credit does not mark the minimum covered.
  const pending = await read([debit(9106, 2000, { pending: true })]);
  assert.deepEqual([pending.covered, pending.due], [false, MINIMUM], 'a pending payer debit does not release the minimum');
  const pendingNoted = await read([debit(9106, 2000, { pending: true, notes: 'card payment: Travel Visa' })]);
  assert.deepEqual([pendingNoted.covered, pendingNoted.due], [false, MINIMUM], 'a pending noted payer debit does not release the minimum either');

  // 5. Controls that must keep the full minimum: an e-transfer description, a debit that fits no minimum, a smaller one.
  for (const [label, row] of [['an e-transfer debit', debit(9107, 2000, { payee: 'INTERAC E-TRANSFER SENT', label: 'Transfer' })],
    ['a debit of a different amount', debit(9109, 2500)], ['a smaller debit', debit(9108, 1500)]]) {
    const held = await read([row]);
    assert.deepEqual([held.covered, held.due], [false, MINIMUM], label + ' does not release the minimum');
  }

  // 8. Two cards with the same minimum, one 20 debit with no note: it fits both, so it counts toward neither and Bills keeps the
  // minimum due for both. With the second card's minimum at 31 the same unnoted debit fits one card only, but a fit by amount is no
  // longer a payment (:15): it still counts toward neither.
  const fitsOne = await read([debit(9302, 2000)], MINIMUM, true, 31);
  assert.deepEqual([fitsOne.paid, fitsOne.due, fitsOne.otherPaid, fitsOne.otherCovered], [0, MINIMUM, 0, false], 'the debit fits one card by amount only: it pays neither');
  const fitsOneNoted = await read([debit(9302, 2000, { notes: 'card payment: Travel Visa' })], MINIMUM, true, 31);
  assert.deepEqual([fitsOneNoted.paid, fitsOneNoted.due, fitsOneNoted.otherPaid, fitsOneNoted.otherCovered], [20, 0, 0, false], 'control: the noted debit is that card\'s payment');
  const twin = await read([debit(9302, 2000)], MINIMUM, true);
  assert.deepEqual([twin.paid, twin.due, twin.covered, twin.otherPaid, twin.otherCovered], [0, MINIMUM, false, 0, false],
    'two candidate cards by minimum: Credit counts it toward neither and Bills keeps the minimum');

  // 9b. Two receipts on two cards: the debit counts toward neither and Bills keeps both minimums.
  const twoReceipts = await read([debit(9303, 2000, { when: 2, sync: 2 }), receipt(9304, 2000, { when: 2, sync: 2 }),
    receipt(9305, 2000, { when: 2, sync: 2, key: 'second' })], MINIMUM, true);
  // Each card carries an unidentified credit, so each card's paid back is a dash, not a zero (3.1-1; TL D21 (d) the dash is accepted).
  assert.deepEqual([twoReceipts.paid, twoReceipts.due, twoReceipts.covered, twoReceipts.otherPaid, twoReceipts.otherCovered], [null, MINIMUM, false, null, false],
    'two receipts on two cards: the debit counts toward neither and Bills keeps both minimums');

  // 10. Two equal debits and ONE receipt (Rule 1): two candidate debits for one receipt count toward nothing.
  const twoDebits = await read([debit(9306, 2000, { when: 2, sync: 2 }), debit(9307, 2000, { when: 2, sync: 2 }),
    receipt(9308, 2000, { when: 2, sync: 2 })]);
  assert.deepEqual([twoDebits.paid, twoDebits.due], [null, MINIMUM], 'two debits for one receipt: neither counts (dash: an unidentified credit is on the card), the minimum stays due');

  // 11. Two equal debits and no receipt, one card with one 20 minimum (Rule 2): two candidate debits for one expected
  // amount count toward nothing.
  const twoNoReceipt = await read([debit(9309, 2000), debit(9310, 2000)]);
  assert.deepEqual([twoNoReceipt.paid, twoNoReceipt.due], [0, MINIMUM], 'two debits for one expected minimum: neither counts');

  // 7. The same NOTED debit from the WEEKLY account (not Bills). Ruled (Q1 settled): Amendment 3.1-3 keeps each
  // minimum held until a proved repayment, from whichever account, covers that card in its window; then only the
  // covered part is released, once. It is later than #1916. The noted Weekly payment is confirmed repayment for Travel, so the minimum is released
  // (due 0), once.
  const weekly = await read([debit(9301, 2000, { key: 'weekly', notes: 'card payment: Travel Visa' })]);
  assert.deepEqual([weekly.paid, weekly.paidTrust, weekly.due], [20, 'calculated', 0], 'a noted debit from another household account releases the Bills minimum (line 15, from any account)');
  // Control: the same debit from the same account with NO note proves no coverage, so nothing is released and the card is not paid.
  const weeklyUnnoted = await read([debit(9302, 2000, { key: 'weekly' })]);
  assert.deepEqual([weeklyUnnoted.paid, weeklyUnnoted.covered, weeklyUnnoted.due], [0, false, MINIMUM], 'an UNNOTED payment from the same account releases nothing');

  // Receipt pairs. A posted debit with the card's own POSTED payment credit is a real posted payment (TL D21/FL-C2, accepted Dec 20);
  // a PENDING credit is not (the pair is not counted, paid back is a dash, the minimum stays held: 3.1-3, 3.3).
  // 2. A posted debit larger than the minimum with a unique PENDING issuer receipt.
  const pendingReceipt = await read([debit(9102, 6200), receipt(9103, 6200, { pending: true })]);
  assert.deepEqual([pendingReceipt.paid, pendingReceipt.covered, pendingReceipt.due], [null, false, MINIMUM]);
  assert.equal(pendingReceipt.close, none.close - 62, 'the 62 left the account and the minimum is still held');
  // 3. The posted-receipt control: paid in full, nothing due.
  const postedReceipt = await read([debit(9104, 6200), receipt(9105, 6200)]);
  assert.deepEqual([postedReceipt.paid, postedReceipt.paidTrust, postedReceipt.due], [62, 'calculated', 0]);
  // 6. A noted debit plus a separate same-card payment with its receipt: both count once in Credit.
  const noted = debit(772901, 2731, { notes: 'card payment: Travel Visa' });
  const second = debit(772902, 2731, { when: 5, sync: 5, payee: 'CD456 TFR-TO C/C' });
  const pair = receipt(772903, 2731, { payee: 'CD456 TFR-FR C/C' });
  for (const rows of [[noted, second, pair], [pair, second, noted]]) {
    const both = await read(rows, 27.31);
    assert.deepEqual([both.paid, both.covered, both.due], [54.62, true, 0], 'both payments count once; Bills does not restore the minimum');
  }
  // 9. Control: the same debit with a posted receipt on one card only is that card's payment.
  const oneReceipt = await read([debit(9303, 2000, { when: 2, sync: 2 }), receipt(9304, 2000, { when: 2, sync: 2 })], MINIMUM, true, 31);
  assert.deepEqual([oneReceipt.paid, oneReceipt.due, oneReceipt.otherPaid], [20, 0, 0], 'control: one receipt makes one candidate');
}
module.exports = { proveBillsMinimumFollowsPayingSide };
