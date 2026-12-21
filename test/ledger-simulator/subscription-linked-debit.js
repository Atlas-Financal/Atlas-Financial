'use strict';

// Rule 17 and CITATIONS.md:14 require a specific link, qualifying bill history or item note.
// Invented simulator household, seed 73. Amount and timing alone leave the debit in Other.
const assert = require('node:assert/strict');
const { date, terms } = require('./household');
const { build } = require('./habits');
const { replay } = require('./replay');

const SEED = 73;
const START = 3;
const READ_DAY = 4;
const CENTS = terms(SEED).subscription;

const otherRow = (view, id) => view.budgets.find((b) => b.id === 'other-spending')?.rows.find((r) => r.id === id);
const bell = (view) => view.bills.find((b) => b.id === 'bell' && b.date === date(START));

async function read(mutate = () => {}, extra = []) {
  const event = build(SEED, 'subscription-paypal', START);
  mutate(event);
  const { view } = await replay(SEED, READ_DAY, [event, ...extra]);
  const debit = event.rows[0];
  return { view, debit, event };
}

async function proveSubscriptionLinkedDebit() {
  // Fixture truth: the debit is the processor-named row, at the subscription's own amount, carrying the link.
  const linked = await read();
  assert.equal(linked.debit.cents, CENTS, 'the invented debit is the scheduled amount');
  assert.equal(linked.debit.payee.startsWith('PAYPAL'), true);
  assert.equal(linked.debit.raw.recurring_id, 97233);
  assert.ok(bell(linked.view), 'the subscription occurrence is published');
  assert.equal(bell(linked.view).paid, true, 'the subscription reads paid');
  assert.equal(otherRow(linked.view, linked.debit.id), undefined, 'the linked debit is not counted in Other');

  // Control: the same debit without the link has no proof it is this bill, so it still counts in Other.
  const unlinked = await read((e) => {
    for (const r of e.rows) r.raw = {};
  });
  assert.equal(otherRow(unlinked.view, unlinked.debit.id)?.cents, CENTS, 'control: an unlinked processor debit counts in Other');

  // D57 (TL-DECISIONS-OPEN.md:215): $13.14 in Other with no observed receipt.
  // The separately authorized schedule basis still applies.
  assert.equal(unlinked.view.amounts.billPaid, 0, 'unlinked debit: zero paid receipts');
  assert.equal(bell(unlinked.view)?.basis, 'schedule-trust-on-due', 'schedule settlement keeps its own basis');

  // CITATIONS.md:14: without schedule settlement the same occurrence is still due.
  const due = await read((event) => {
    for (const row of event.rows) row.raw = {};
    event.configure = (world) => {
      const rule = world.bills.find((bill) => bill.id === 'bell').rule;
      delete rule.settlesWhen;
      rule.lunchMoneyRecurringIds = ['97233'];
    };
  });
  assert.equal(bell(due.view)?.paid, false, 'unlinked subscription is still due');
  assert.equal(due.view.amounts.billPaid, 0, 'still due: zero paid receipts');
  assert.equal(otherRow(due.view, due.debit.id)?.cents, CENTS, 'still due: debit remains in Other');

  // Amendment 3.7 (AMENDMENTS-EXPORT.md:304) and D57 (TL-DECISIONS-OPEN.md:215):
  // 11.88 + 13.14 + 600 = 625.02, above the 481.39 pot.
  // The pre-Budget amount 2,113.45 less 625.02 is 1,488.43.
  const shopping = build(SEED, 'shopping', START - 1);
  shopping.entries[0].cents = shopping.rows[0].cents = shopping.purchases[0].versions[0].cents = 60000;
  const overflow = await read((event) => { for (const row of event.rows) row.raw = {}; }, [shopping]);
  assert.equal(overflow.view.qualified, true);
  assert.equal(CENTS, 1314);
  assert.equal(unlinked.view.amounts.householdHold, 48139, 'Budget pot');
  assert.equal(overflow.view.amounts.spending, 62502, 'one unlinked debit plus Shopping');
  assert.equal(overflow.view.amounts.householdHold, 62502, 'above the pot, reserve total spending');
  assert.equal(overflow.view.amounts.surplus, 148843, 'above-pot Surplus retains the unlinked debit');

  // D57: an unrelated spending-category debit cannot become a bill payment.
  const wrong = await read((event) => {
    for (const row of event.rows) row.raw = {};
    event.rows[0].label = 'Shopping';
  });
  assert.equal(wrong.view.amounts.billPaid, 0, 'wrong debit never pays the bill');
  assert.equal(wrong.view.budgets.find((budget) => budget.id === 'shopping')?.rows
    .find((row) => row.id === wrong.debit.id)?.cents, CENTS, 'wrong debit remains Shopping');

  // Control: a second linked debit for the same occurrence is a separate purchase, so one of the two is still
  // counted in Other (one purchase is never counted twice and never dropped).
  const twin = build(SEED, 'subscription-paypal', START + 1);
  const both = await read(() => {}, [twin]);
  const counted = [both.debit.id, twin.rows[0].id].filter((id) => otherRow(both.view, id)?.cents === CENTS);
  assert.equal(counted.length, 1, 'control: a second linked debit is counted once in Other');
  return { linkedInOther: false, unlinkedInOther: true };
}

module.exports = { proveSubscriptionLinkedDebit };

if (require.main === module) {
  proveSubscriptionLinkedDebit().then(
    () => console.log('Linked subscription debit and its controls passed.'),
    (error) => { console.error(error); process.exitCode = 1; }
  );
}
