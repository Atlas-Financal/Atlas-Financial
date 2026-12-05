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

  // 1. A posted debit that fits exactly one confirmed minimum (no note, link or receipt): Credit counts it at estimated
  // strength and Bills releases the minimum; the account leaves the 20 once (same close as the unpaid minimum).
  const inferred = await read([debit(9101, 2000)]);
  assert.deepEqual([inferred.paid, inferred.paidTrust, inferred.covered], [20, 'estimated', true], 'Credit counts it at estimated');
  assert.equal(inferred.due, 0, 'Bills releases the minimum once the debit has posted');
  assert.equal(inferred.close, none.close, 'the 20 leaves the Bills account once, not twice');

  // 2. A posted debit larger than the minimum with a unique PENDING issuer receipt: the minimum is covered.
  const pendingReceipt = await read([debit(9102, 6200), receipt(9103, 6200, { pending: true })]);
  assert.deepEqual([pendingReceipt.paid, pendingReceipt.covered, pendingReceipt.due], [62, true, 0]);
  assert.equal(pendingReceipt.close, none.close - 42, 'the 42 beyond the minimum leaves too; the 20 once');

  // 3. The posted-receipt control is unchanged: paid in full, nothing due.
  const postedReceipt = await read([debit(9104, 6200), receipt(9105, 6200)]);
  assert.deepEqual([postedReceipt.paid, postedReceipt.paidTrust, postedReceipt.due], [62, 'calculated', 0]);

  // 4. A PENDING payer debit keeps its cash reserved and Credit does not mark the minimum covered.
  const pending = await read([debit(9106, 2000, { pending: true })]);
  assert.deepEqual([pending.covered, pending.due], [false, MINIMUM], 'a pending payer debit does not release the minimum');

  // 5. Controls that must keep the full minimum: an e-transfer description, a debit that fits no minimum, a smaller one.
  for (const [label, row] of [['an e-transfer debit', debit(9107, 2000, { payee: 'INTERAC E-TRANSFER SENT', label: 'Transfer' })],
    ['a debit of a different amount', debit(9109, 2500)], ['a smaller debit', debit(9108, 1500)]]) {
    const held = await read([row]);
    assert.deepEqual([held.covered, held.due], [false, MINIMUM], label + ' does not release the minimum');
  }

  // 6. A noted debit plus a separate same-card payment with its receipt (Grok Bot, batch 14): both count once in Credit,
  // and Bills must not bring the full minimum back (reversing the order changes nothing).
  const noted = debit(772901, 2731, { notes: 'card payment: Travel Visa' });
  const second = debit(772902, 2731, { when: 5, sync: 5, payee: 'CD456 TFR-TO C/C' });
  const pair = receipt(772903, 2731, { payee: 'CD456 TFR-FR C/C' });
  for (const rows of [[noted, second, pair], [pair, second, noted]]) {
    const both = await read(rows, 27.31);
    assert.deepEqual([both.paid, both.covered, both.due], [54.62, true, 0], 'both payments count once; Bills does not restore the minimum');
  }

  // 7. The same debit from the WEEKLY account (a household account that is not Bills): Credit may count it, but it never left
  // Bills, so Bills keeps the minimum due and its close is the unpaid close (a reserve or Weekly payment never released it).
  const weekly = await read([debit(9301, 2000, { key: 'weekly', notes: 'card payment: Travel Visa' })]);
  assert.deepEqual([weekly.paid, weekly.paidTrust, weekly.due], [20, 'calculated', MINIMUM], 'a noted debit from another household account never releases the Bills minimum');

  // 8. Two cards with the same minimum, one 20 debit with no note: it fits both (Rule 2), so it counts toward neither
  // (rule 17, OD-044) and Bills keeps the minimum due for both. Control: when the second card's minimum is 31 the same
  // debit fits one card only, so it is that card's payment and Bills releases it: the two candidates above are real fits.
  const fitsOne = await read([debit(9302, 2000)], MINIMUM, true, 31);
  assert.deepEqual([fitsOne.paid, fitsOne.due, fitsOne.otherPaid, fitsOne.otherCovered], [20, 0, 0, false], 'control: the debit fits exactly one card');
  const twin = await read([debit(9302, 2000)], MINIMUM, true);
  assert.deepEqual([twin.paid, twin.due, twin.covered, twin.otherPaid, twin.otherCovered], [0, MINIMUM, false, 0, false],
    'two candidate cards by minimum: Credit counts it toward neither and Bills keeps the minimum');

  // 9. Two cards each receive a 20 credit and one 20 debit left Bills (Rule 1: receipts): both cards are candidates, so it
  // counts toward neither. Control: the same debit with a receipt on one card only is that card's payment.
  const oneReceipt = await read([debit(9303, 2000, { when: 2, sync: 2 }), receipt(9304, 2000, { when: 2, sync: 2 })], MINIMUM, true, 31);
  assert.deepEqual([oneReceipt.paid, oneReceipt.due, oneReceipt.otherPaid], [20, 0, 0], 'control: one receipt makes one candidate');
  const twoReceipts = await read([debit(9303, 2000, { when: 2, sync: 2 }), receipt(9304, 2000, { when: 2, sync: 2 }),
    receipt(9305, 2000, { when: 2, sync: 2, key: 'second' })], MINIMUM, true);
  assert.deepEqual([twoReceipts.paid, twoReceipts.due, twoReceipts.covered, twoReceipts.otherPaid, twoReceipts.otherCovered], [0, MINIMUM, false, 0, false],
    'two receipts on two cards: the debit counts toward neither and Bills keeps both minimums');

  // 10. Two equal debits and ONE receipt (Rule 1): two candidate debits for one receipt count toward nothing.
  const twoDebits = await read([debit(9306, 2000, { when: 2, sync: 2 }), debit(9307, 2000, { when: 2, sync: 2 }),
    receipt(9308, 2000, { when: 2, sync: 2 })]);
  assert.deepEqual([twoDebits.paid, twoDebits.due], [0, MINIMUM], 'two debits for one receipt: neither counts, the minimum stays due');

  // 11. Two equal debits and no receipt, one card with one 20 minimum (Rule 2): two candidate debits for one expected
  // amount count toward nothing.
  const twoNoReceipt = await read([debit(9309, 2000), debit(9310, 2000)]);
  assert.deepEqual([twoNoReceipt.paid, twoNoReceipt.due], [0, MINIMUM], 'two debits for one expected minimum: neither counts');
}
module.exports = { proveBillsMinimumFollowsPayingSide };
