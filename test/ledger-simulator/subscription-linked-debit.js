'use strict';

// #2100: a subscription settled by its schedule must not also have its processor-named debit counted in Other
// spending. Grok Bot's rule 17 answer (#2097-#2100): the proof that a payment is a given bill is the payment's
// link to that bill's recurring item. The category, the payee name and the amount are never the proof.
// Invented simulator household, seed 73. Expected values come from the journal, not from the code under test.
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
  // The old behaviour: the bill read Paid on schedule and the same debit also counted in Other (cents > 0).
  assert.ok(bell(linked.view), 'the subscription occurrence is published');
  assert.equal(bell(linked.view).paid, true, 'the subscription reads paid');
  assert.equal(otherRow(linked.view, linked.debit.id), undefined, 'the linked debit is not counted in Other');

  // Control: the same debit without the link has no proof it is this bill, so it still counts in Other.
  const unlinked = await read((e) => {
    for (const r of e.rows) r.raw = {};
  });
  assert.equal(otherRow(unlinked.view, unlinked.debit.id)?.cents, CENTS, 'control: an unlinked processor debit counts in Other');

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
