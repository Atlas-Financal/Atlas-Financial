'use strict';

// FL-S3b (replaces FL-S3): a Savings payment dated AFTER the Savings reading that no tagged purchase received left Savings once, and nothing else on
// the Stack path takes it off the pot. The Stack now (1) counts it against the pot, at the front of the pour, when its card is known, net of what that
// card already reserves for its unpaid purchases (a payment to a card pays that card's reserved purchases first); (2) blanks the reserves when its
// card or its amount is unknown (the figures that depend on the card); and (3) never blanks a figure that stays supported under every destination.
// Hand arithmetic (invented figures, never read from the code under test). The Savings balance reads 200.00 on day 0 (or 300.00 where stated);
// the card is paid from Savings once, on day 3, after that reading. Rules: AMENDMENTS-EXPORT L222 3.5 rule 1 (a tagged purchase is paid by Savings),
// L15 "release only the covered reserve, once", L105 "count ledger evidence once", L9 3.1-1 "show each figure supported by its own evidence;
// a problem on one card leaves other cards visible".
//   A  open 12.00 (day 2) is paid by the 40.99 payment (day 3); the other 28.99 left Savings: pot 200.00 - 40.99 = 159.01.      (was 188.00)
//   B  open 12.00 on day 5 (after payment 12.00 on day 3): the payment cannot be that purchase; pot 188.00, the unpaid 12.00 reserved: 176.00. (was 188.00)
//   C  open 12.00 on day 5, payment 40.99 on day 3: pot 159.01, 12.00 reserved: 147.01.                                         (was 188.00)
//   E  finished 28.99 on day 5, open 12.00 on day 2 paid by the 40.99: pot 159.01.                                              (was 188.00)
//   F  finished 28.99 and open 12.00 both on day 5, payment 40.99 on day 3: pot 159.01, 12.00 reserved: 147.01.                  (was 188.00)
//   G  finished only 28.99 on day 5, payment 28.99 on day 3: pot 171.01.                                                        (was 200.00)
//   K  open 12.00 on the Cashback card, the 40.99 goes to the Travel Visa (card note): pot 159.01, 12.00 reserved: 147.01.       (was 188.00)
//   TD the same with no card note (a TD card-payment identity): 147.01.   Lcat the payment carries a category only on both legs: pot 159.01 less the paid 12.00.
//   Krev / K2: a payment whose card the ledger cannot tell (note unknown, no derived payment) blanks the reserves (the figure depends on its card).
//   S  the balance is dated the payment day: whether the payment is already in it is unknown, so the figure is blank.
//   HIGH-1 (balance 300.00): the Cashback purchase 12.00 and a 40.99 TD payment to the Travel Visa: pot 259.01 still funds loom's whole 239.85, so 239.85 stays
//          under every destination of the payment. HIGH-2 (balance 300.00, loom goal 30.00 on Cashback, kite 28.99 on the Travel Visa, payment 29.00 or
//          40.99 to the Travel Visa): kite 222.86 and loom 18.00 stay, the Cashback figure is not blanked by the Travel Visa payment.
// Controls that must stay: H (finished 28.99 day 1, payment 28.99 placed: 171.01), I (open 12.00 day 2, payment 12.00 placed: 188.00),
// J (the payment already in the reported balance: 200.00), D (one payment for both purchases to the cent: 159.01), L (no card note and a non-card payee: not a card payment).
const assert = require('node:assert/strict');
const Memory = require('../scripts/server-observation-memory');
// From the fixture file: the scenario file loads the browser runner, and this standalone test must not reach it.
const { update, cardPurchase } = require('./ledger-simulator/savings-item-remaining-fixture');
const { providerId, date } = require('./ledger-simulator/household');
const { loadStackPage } = require('./lib/budget-page-harness');

const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
// kite (tag 72101) is the finished-goal purchase, loom (tag 72102) the open-goal purchase; one Savings->card payment pays for them.
function world({ finishedDay = 1, openDay = 2, payDay = 3, paid = 4099, withOpen = true, withFinished = true } = {}) {
  const event = cardPurchase();
  for (const row of event.rows) if (row.tags?.length) row.tags = [72101];
  const legs = event.transfers[0];
  const base = event.rows.find(row => row.tags?.length), baseEntry = event.entries.find(entry => entry.id === base.id);
  const place = (row, day) => { row.when = day; row.sync = day; };
  place(base, finishedDay); baseEntry.day = finishedDay;
  event.purchases[0].versions.forEach(version => { version.day = finishedDay; version.when = finishedDay; });
  if (withOpen) {
    const second = { ...base, id: base.id + 20, cents: 1200, tags: [72102] };
    place(second, openDay); event.rows.push(second);
    event.entries.push({ ...baseEntry, id: second.id, cents: 1200, day: openDay });
    event.purchases.push({ ...event.purchases[0], ids: [second.id], versions: event.purchases[0].versions.map(v => ({ ...v, cents: 1200, day: openDay, when: openDay })) });
  }
  if (!withFinished) {
    event.rows = event.rows.filter(row => row.id !== base.id);
    event.entries = event.entries.filter(entry => entry.id !== base.id);
    event.purchases = event.purchases.filter(purchase => !purchase.ids.includes(base.id));
  }
  for (const row of event.rows) if (row.id === legs.debit || row.id === legs.receipt) { row.cents = Math.sign(row.cents) * paid; place(row, payDay); }
  for (const entry of event.entries) if (entry.id === legs.debit || entry.id === legs.receipt) { entry.cents = Math.sign(entry.cents) * paid; entry.day = payDay; }
  legs.cents = paid; legs.at = payDay;
  return event;
}
const toCashback = event => {
  for (const row of event.rows) if (row.tags && row.tags.includes(72102)) row.key = 'second';
  for (const entry of event.entries) if (entry.cents === 1200 && entry.key === 'card') entry.key = 'second';
};
const onDebit = (event, fn) => { const legs = event.transfers[0]; for (const row of event.rows) if (row.id === legs.debit) fn(row); };
const noNote = event => onDebit(event, row => { delete row.notes; });
const nonCardPayee = event => onDebit(event, row => { delete row.notes; row.payee = 'E-TRANSFER SAVINGS'; });
const categoryOnly = event => {
  const legs = event.transfers[0];
  for (const row of event.rows) {
    if (row.id === legs.debit) { delete row.notes; row.payee = 'E-TRANSFER SAVINGS'; row.label = 'Credit Card Payment'; }
    if (row.id === legs.receipt) row.label = 'Credit Card Payment';
  }
};
// purchase on the Travel Visa, the payment (note 'Cashback' the ledger cannot resolve) goes to the Cashback card
const toOtherCard = event => {
  const legs = event.transfers[0];
  for (const row of event.rows) { if (row.id === legs.debit) row.notes = 'card payment: Cashback'; if (row.id === legs.receipt) row.key = 'second'; }
  for (const entry of event.entries) if (entry.id === legs.receipt) entry.key = 'second';
  legs.to = 'second';
};
const secondPayment = event => {
  const debitId = 1300001, receiptId = 1300002, cents = 2899, day = 4;
  event.rows.push({ id: debitId, when: day, sync: day, key: 'pool', cents, label: 'Payment, Transfer', payee: 'QQ129 TFR-TO C/C', notes: 'card payment: Cashback' });
  event.rows.push({ id: receiptId, when: day, sync: day, key: 'second', cents: -cents, label: 'Payment, Transfer', payee: 'PAYMENT - THANK YOU' });
  event.entries.push({ id: debitId, key: 'pool', cents, day }, { id: receiptId, key: 'second', cents: -cents, day });
  event.transfers.push({ from: 'pool', to: 'second', cents, debit: debitId, receipt: receiptId, at: day });
};
const loomGoal = amount => input => { const goal = input.data.plan.commitments.find(row => row.id === 'loom'); goal.amount = amount; delete goal.amountMin; delete goal.amountMax; };
const both = (...edits) => input => edits.forEach(edit => edit && edit(input));
// Saved figure of the kite and loom goal cards on the Stack (null = blank).
async function saved(opts, { at = 0, balance = 200, readDay = 13, mutate, extra } = {}) {
  const event = world(opts);
  if (mutate) mutate(event);
  const data = await update(Memory.create(), event, readDay, 29000, 120, both(reportedAt(at, balance), extra));
  const savings = (await loadStackPage({ data })).context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const pick = id => { const row = savings.items.find(item => item.id === 'commitment:' + id); return row ? row.saved : null; };
  return { kite: pick('kite'), loom: pick('loom'), unallocated: savings.totals.unallocated };
}
const results = [];
const check = (name, fn) => results.push([name, fn]);
const READINGS = [0, 2];

// ---- the named hole and its family: counted against the pot (never above the hand value)
check('A open 12.00 d2 paid by a 40.99 payment d3, balance 200: 159.01 (was 188.00)', async () => {
  for (const at of READINGS) assert.equal((await saved({ withFinished: false }, { at })).loom, 159.01, 'reading d' + at);
});
check('B open 12.00 d5 after a 12.00 payment d3: 176.00, the unpaid 12.00 reserved (was 188.00)', async () => {
  assert.equal((await saved({ withFinished: false, openDay: 5, paid: 1200 })).loom, 176);
});
check('C open 12.00 d5, payment 40.99 d3: 147.01 (was 188.00)', async () => {
  assert.equal((await saved({ withFinished: false, openDay: 5 })).loom, 147.01);
});
check('E finished d5 + open d2, payment 40.99 d3 (the INBOX case; the S2 fail-safe was silent): 159.01 (was 188.00)', async () => {
  for (const at of READINGS) assert.equal((await saved({ finishedDay: 5 }, { at })).loom, 159.01, 'reading d' + at);
});
check('F finished d5 + open d5, payment 40.99 d3: 147.01 (was 188.00)', async () => {
  assert.equal((await saved({ finishedDay: 5, openDay: 5 })).loom, 147.01);
});
check('G finished only 28.99 d5, payment 28.99 d3: 171.01 (was 200.00)', async () => {
  assert.equal((await saved({ finishedDay: 5, withOpen: false, paid: 2899 })).loom, 171.01);
});

// ---- a payment to a DIFFERENT card than the reserve's, and one whose card is unknown
check('K open 12.00 on Cashback, 40.99 (card note) to the Travel Visa: pot 159.01, 12.00 reserved: 147.01 (was 188.00)', async () => {
  for (const at of READINGS) assert.equal((await saved({ withFinished: false }, { at, mutate: toCashback })).loom, 147.01, 'reading d' + at);
});
check('TD the same with no card note (TD card-payment identity): 147.01 (was 188.00)', async () => {
  assert.equal((await saved({ withFinished: false }, { balance: 200, mutate: event => { toCashback(event); noNote(event); } })).loom, 147.01);
});
check('Lcat the payment is a card payment by category only on both legs: pot 159.01 (was 188.00)', async () => {
  assert.equal((await saved({ withFinished: false }, { mutate: categoryOnly })).loom, 159.01);
});
check('Krev payment to another card the ledger cannot name (note unknown, no derived payment): blank (was 188.00)', async () => {
  assert.equal((await saved({ withFinished: false }, { mutate: toOtherCard })).loom, null);
});
check('K2 a placed 12.00 payment plus a second 28.99 payment to a card the ledger cannot name: blank (was 188.00)', async () => {
  assert.equal((await saved({ withFinished: false, paid: 1200 }, { mutate: secondPayment })).loom, null);
});
check('S same-day: the balance is dated the payment day (open 12.00 d5, payment 40.99 d3 read d3): the order is unknown, blank (was 188.00)', async () => {
  assert.equal((await saved({ withFinished: false, openDay: 5 }, { at: 3 })).loom, null);
});

// ---- supported figures are not blanked (HIGH-1, HIGH-2)
check('HIGH-1 balance 300, open 12.00 on Cashback, 40.99 to the Travel Visa with and without a card note: 239.85 stays', async () => {
  for (const mutate of [toCashback, event => { toCashback(event); noNote(event); }])
    assert.equal((await saved({ withFinished: false }, { balance: 300, mutate })).loom, 239.85);
});
check('HIGH-2 two cards, kite 28.99 on the Travel Visa, loom 12.00 on Cashback (goal 30.00), 29.00 (rounded) payment: kite 222.86, loom 18.00 stay', async () => {
  const got = await saved({ paid: 2900 }, { balance: 300, readDay: 6, extra: loomGoal(30), mutate: toCashback });
  assert.deepEqual([got.kite, got.loom], [222.86, 18]);
});
check('HIGH-2 the same with a bare 40.99 payment and no card note: kite 222.86, loom 18.00 stay', async () => {
  const got = await saved({}, { balance: 300, readDay: 6, extra: loomGoal(30), mutate: event => { toCashback(event); noNote(event); } });
  assert.deepEqual([got.kite, got.loom], [222.86, 18]);
});
check('HIGH-2 the kite purchase d5 is after the 29.00 payment d3, no card note: loom 18.00 stays', async () => {
  const got = await saved({ finishedDay: 5, paid: 2900 }, { balance: 300, extra: loomGoal(30), mutate: event => { toCashback(event); noNote(event); } });
  assert.equal(got.loom, 18);
});

// ---- CONTROLS (green on the release too): these must not move
check('control H finished 28.99 d1, payment 28.99 d3 placed: 171.01', async () => {
  for (const at of READINGS) assert.equal((await saved({ withOpen: false, paid: 2899 }, { at })).loom, 171.01, 'reading d' + at);
});
check('control I open 12.00 d2, payment 12.00 d3 placed in full: 188.00', async () => {
  for (const at of READINGS) assert.equal((await saved({ withFinished: false, paid: 1200 }, { at })).loom, 188, 'reading d' + at);
});
check('control J the payment is already in the reported balance (200.00 read on d4, payment 12.00 on d3): 200.00', async () => {
  assert.equal((await saved({ withFinished: false, paid: 1200 }, { at: 4 })).loom, 200);
});
// Hand: the payment is to the cent the two purchases it pays, 28.99 + 12.00 = 40.99. Savings read 200.00 before it, so it holds
// 200.00 - 40.99 = 159.01 now and nothing is still owed to the card. Every part is known, so the figure is shown (Amendment 3.1-1).
check('control D finished d1 + open d2, payment 40.99 d3 pays both to the cent: 159.01', async () => {
  assert.equal((await saved({}, {})).loom, 159.01);
});
check('control L payment with no card note and a non-card payee is not a card payment: the release figure 188.00 (flagged residual: needs the matching file)', async () => {
  assert.equal((await saved({ withFinished: false }, { mutate: nonCardPayee })).loom, 188);
});

async function proveAfterReadingPayment() {
  const failures = [];
  for (const [name, fn] of results) {
    try { await fn(); console.log('PASS ' + name); } catch (error) {
      failures.push(name);
      console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n').slice(0, 9).join('\n     '));
    }
  }
  assert.equal(failures.length, 0, failures.length + ' of ' + results.length + ' checks failed');
}

module.exports = { proveAfterReadingPayment, saved };
if (require.main === module) proveAfterReadingPayment().then(() => console.log('PASS an unplaced Savings payment after the reading is counted or blanked, never served above the hand value'), error => {
  console.error(error.message);
  process.exitCode = 1;
});
