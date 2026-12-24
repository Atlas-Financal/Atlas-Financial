'use strict';
// #1977 (Grok Bot rule 17, Plan #6 thread, 2026-12-02 12:15 UTC, recorded at #1977 7345347186): "No link means no pairing,
// and e-transfers cannot be matched on amount alone. The transfer stays 'to confirm', the hold stays, and it cannot release
// Bills (see #1916: #1705 requires the same paying account)." An unnoted debit that left the emergency reserve, Weekly or
// the savings pool, beside a same-amount receipt on a card, must neither count toward that card nor release the Bills
// minimum. Invented ledger through the real Stack shell; expectations written by hand from the rule. Controls: the same
// pair from Bills does release it, so the receipt really would pair, and the unpaid baseline shows the hold.
const assert = require('node:assert/strict');
const { account, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const DAY = 5, SEED = 73, MINIMUM = 20, CENTS = 2000;
const debit = (id, key, extra = {}) => ({ id, key, when: 2, sync: 2, cents: CENTS, label: 'Payment, Transfer', payee: 'ZZ123 TFR-TO C/C', ...extra });
const receipt = (id, key, extra = {}) => ({ id, key, when: 2, sync: 2, cents: -CENTS, label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU', ...extra });
async function read(rows) {
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when }));
  const events = [{ start: 2, rows, entries }];
  const input = world(SEED, DAY, events);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = MINIMUM;
  const { data, qualified } = await observation(SEED, DAY, events, undefined, input);
  assert.ok(qualified, 'invented ledger qualifies');
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const bill = view.bills.find(row => row.id === 'sim-card-minimum');
  const card = view.stackSummary.credit.lines.find(row => row.id === account.card);
  return { due: bill.remaining, paid: card.paidBack.amount, covered: card.minimumCovered.value, close: view.billsAccountPeriodBalance.amount };
}
async function proveUnlinkedTransferKeepsMinimum() {
  const none = await read([]);
  assert.deepEqual([none.due, none.paid, none.covered], [MINIMUM, 0, false], 'control: no payment, the minimum is due');
  // Paid back is a dash (null), not a zero, wherever an unidentified credit sits on the card itself: zero only when verified
  // (3.1-1; TL D5/D21 (d) the dash is accepted). A credit on the OTHER card leaves this card's paid back a verified 0.
  for (const [label, rows, paid] of [
    ['reserve debit with a posted receipt', [debit(9511, 'reserve'), receipt(9512, 'card')], null],
    ['reserve debit with a pending receipt', [debit(9513, 'reserve'), receipt(9514, 'card', { pending: true })], null],
    ['Weekly debit with a posted receipt', [debit(9515, 'weekly'), receipt(9516, 'card')], null],
    ['reserve debit with the receipt on the other card', [debit(9517, 'reserve'), receipt(9518, 'second')], 0],
  ]) {
    const held = await read(rows);
    assert.deepEqual([held.due, held.paid, held.covered, held.close], [MINIMUM, paid, false, none.close],
      label + ': nothing is paid back, the minimum stays due, and the Bills close is the unpaid close');
  }
  // Control: the same pair from Bills is the card's real POSTED payment (TL D21/FL-C2, Dec 20): paid back 20, the minimum released.
  const fromBills = await read([debit(9501, 'bills'), receipt(9502, 'card')]);
  assert.deepEqual([fromBills.due, fromBills.paid, fromBills.covered], [0, 20, true], 'control: from Bills the pair is a payment');
}
module.exports = { proveUnlinkedTransferKeepsMinimum };
