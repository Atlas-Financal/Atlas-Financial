'use strict';

// #2098 / OD-076. One invented scheduled bill, one posted debit exactly at
// plan. The payee differs from the rule and the note is blank. Only the
// native recurring link changes between the positive and refusal readings.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { world, date, ids, terms } = require('./household');
const { build } = require('./habits');
const { observation } = require('./replay');

const SEED = 73;
const DAY = 3;
const DUE = date(DAY);
const PLANNED = terms(SEED).bill;
const cents = amount => Number.isFinite(amount) ? Math.round(amount * 100) : null;

async function read(mode) {
  const event = build(SEED, 'bill-renamed', DAY);
  const receipt = event.rows[0];
  const events = mode === 'baseline' ? [] : [event];
  if (mode === 'pending') {
    receipt.pending = true;
    event.entries = [];
  }
  const input = world(SEED, DAY, events);
  if (events.length) {
    const rule = input.identity.rules.find(row => row.eventId === 'kiln');
    const debit = input.payload.transactions.find(row => row.id === receipt.id);
    assert.ok(rule && debit && debit.payee !== rule.payeePattern, 'this witness changes the payee');
    assert.equal(debit.notes, null, 'the linked row supplies no note');
    assert.equal(debit.category_id, ids.Utilities);
    assert.deepEqual(debit.tags, [], 'at the planned amount no verification tag is needed');
    assert.equal(debit.recurring_id, undefined, 'the incumbent habit is unlinked');
    const recurring = 72051;
    rule.lunchMoneyRecurringIds = [String(recurring)];
    if (mode === 'linked' || mode === 'pending') debit.recurring_id = recurring;
    if (mode === 'wrong-item') debit.recurring_id = recurring + 1;
  }
  const observed = await observation(SEED, DAY, events, null, input);
  assert.equal(observed.qualified, true, mode + ': qualified simulator observation');
  const data = JSON.parse(JSON.stringify(observed.data));
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const active = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const bill = active.bills.find(row => row.id === 'kiln' && row.date === DUE);
  assert.ok(bill, 'the scheduled bill is present');
  const row = page.blockHtml('cards').split('data-stack-sheet="bill:kiln@' + DUE + '"')[1]?.split('</li>')[0];
  assert.ok(row, 'the scheduled bill appears on the Stack Bills card');
  const localId = observed.join.find(entry => Number(entry.transactionId) === receipt.id)?.localId;
  const links = data.liveOverlay.currentPeriodActuals.representedActuals.filter(entry => entry.id === 'kiln' && entry.pending !== true);
  const owners = Array.from(active.householdBudget).flatMap(category => Array.from(category.recon || [])
    .filter(entry => localId && entry.id === localId).map(entry => [category.id, cents(entry.amount)]));
  return { bill, row, links, owners, localId, surplus: cents(active.stackSummary.surplus.amount) };
}

async function proveBillRenamedRecurringLink() {
  const baseline = await read('baseline');
  assert.equal(baseline.bill.stackBillPaid, false);
  assert.equal(cents(baseline.bill.remaining), PLANNED);
  const linked = await read('linked');
  assert.ok(linked.localId, 'served local id exists');
  assert.deepEqual(linked.links.map(row => [row.date, row.transactionId, cents(row.actual)]),
    [[DUE, linked.localId, PLANNED]], 'exactly one settlement with the actual for the right occurrence');
  assert.equal(linked.bill.stackBillPaid, true);
  assert.equal(cents(linked.bill.remaining), 0);
  assert.match(linked.row, /aria-label="Paid"/);
  assert.deepEqual(linked.owners, [], 'represented debit does not also appear in Other');
  assert.equal(linked.surplus, baseline.surplus,
    'the journal debit at plan replaces the deduction already reserved for the bill');

  // OD-089 (#2207): a sorted pending payment (here sorted by the recurring link) is the payment. It counts once, with
  // no pending mark, and the debit is not also spent in Other. Unlinked and wrong-item rows still settle nothing.
  const pending = await read('pending');
  assert.equal(pending.bill.stackBillPaid, true, 'pending: the sorted pending payment counts as paid');
  assert.equal(cents(pending.bill.remaining), 0);
  assert.match(pending.row, /aria-label="Paid"/);
  assert.doesNotMatch(pending.row, /ending/, 'pending: no pending mark');
  assert.deepEqual(pending.owners, [], 'pending: the debit is not also spent in Other');
  assert.equal(pending.surplus, baseline.surplus, 'pending: the payment replaces the deduction already reserved for the bill');
  for (const mode of ['unlinked', 'wrong-item']) {
    const refused = await read(mode);
    assert.deepEqual(refused.links, [], mode + ': no posted link to this occurrence');
    assert.equal(refused.bill.stackBillPaid, false);
    assert.equal(cents(refused.bill.remaining), PLANNED);
    assert.doesNotMatch(refused.row, /aria-label="Paid"/);
    {
      assert.deepEqual(refused.owners, [['other-spending', PLANNED]], mode + ': posted debit keeps its separate allocation');
      // RP-BILLS rule 3.7 (one Budget pot: max(budgeted, spent)): the refused debit sits in Other spending (owners above),
      // inside the household pot, so the pot stays its budgeted amount and Surplus is unchanged; the bill stays reserved
      // in full (remaining = PLANNED). Surplus may be low, never high (3.3): it is not raised by the refused debit.
      assert.equal(refused.surplus, baseline.surplus, mode + ': rule 3.7 pot absorbs the Other debit; Surplus unchanged');
    }
  }
}

module.exports = { proveBillRenamedRecurringLink };
if (require.main === module) {
  proveBillRenamedRecurringLink()
    .then(() => console.log('PASS renamed bill recurring-link proof'))
    .catch(error => { console.error(error.stack); process.exitCode = 1; });
}
