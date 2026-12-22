'use strict';

// #2099 / OD-076: keep the original unlinked Weekly witness as a refusal
// control; the same debit with the posted recurring-item proof belongs to
// the Bills occurrence once, never also to Other spending.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { world, date, ids, terms } = require('./household');
const { build } = require('./habits');
const { observation } = require('./replay');

const SEED = 73;
const DAY = 3;
const DUE = date(DAY);
const CENTS = terms(SEED).bill;
const RECURRING = 7956321;
const VERIFIED = 7956322;
const cents = value => Number.isFinite(value) ? Math.round(value * 100) : null;

async function read(mode) {
  const event = build(SEED, mode === 'usual' ? 'bill-bills' : 'bill-weekly', DAY);
  const receipt = event.rows[0];
  if (mode === 'pending') {
    receipt.pending = true;
    event.entries = [];
  }
  const events = mode === 'baseline' ? [] : [event];
  const input = world(SEED, DAY, events);
  const rule = input.identity.rules.find(row => row.eventId === 'kiln');
  assert.ok(rule, 'the invented bill has an observer rule');
  if (!['baseline', 'original'].includes(mode)) {
    rule.lunchMoneyRecurringIds = [String(RECURRING)];
    rule.lunchMoneyCategoryIds = [{ id: String(ids.Utilities), name: 'Utilities' }];
    const row = input.payload.transactions.find(row => row.id === receipt.id);
    assert.ok(row && row.category_id === ids.Utilities, 'the Weekly control retains its category');
    if (['linked', 'usual', 'pending'].includes(mode)) row.recurring_id = RECURRING;
    if (mode === 'wrong-item') row.recurring_id = RECURRING + 1;
    if (mode !== 'pending') {
      input.payload.tags.push({ id: VERIFIED, name: 'bill verified' });
      row.tag_ids = [VERIFIED];
    }
  }
  const result = await observation(SEED, DAY, events, null, input);
  assert.equal(result.qualified, true, 'the simulator refresh is qualified');
  const data = JSON.parse(JSON.stringify(result.data));
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const active = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const bill = active.bills.find(row => row.id === 'kiln' && row.date === DUE);
  assert.ok(bill, 'the scheduled occurrence remains visible');
  const cardRow = page.blockHtml('cards').split('data-stack-sheet="bill:kiln@' + DUE + '"')[1]?.split('</li>')[0];
  assert.ok(cardRow, 'the same Bills card row is rendered');
  const localId = result.join.find(row => Number(row.transactionId) === receipt.id)?.localId;
  const links = data.liveOverlay.currentPeriodActuals.representedActuals.filter(row => row.id === 'kiln' && row.date === DUE);
  if (mode !== 'baseline') assert.ok(localId, 'the observed debit retains its local identity');
  const owners = Array.from(active.householdBudget).flatMap(row => Array.from(row.recon || [])
    .filter(entry => localId && entry.id === localId).map(() => row.id));
  return { bill, cardRow, localId, links, owners, surplus: cents(active.stackSummary.surplus.amount) };
}

async function proveBillPaidFromAnotherAccount() {
  const baseline = await read('baseline');
  assert.equal(baseline.bill.stackBillPaid, false);
  assert.equal(cents(baseline.bill.remaining), CENTS);
  for (const mode of ['linked', 'usual']) {
    const actual = await read(mode);
    assert.deepEqual(actual.links.map(row => [row.transactionId, cents(row.actual), row.postedOn]),
      [[actual.localId, CENTS, DUE]], mode + ': one posted receipt for the right bill');
    assert.equal(actual.bill.stackBillPaid, true, mode + ': payment is proved');
    assert.equal(cents(actual.bill.remaining), 0);
    assert.match(actual.cardRow, /aria-label="Paid"/);
    assert.deepEqual(actual.owners, [], mode + ': linked debit does not enter Budget, including Other');
    assert.equal(actual.surplus, baseline.surplus, mode + ': the debit replaces the scheduled bill deduction, not an extra one');
  }
  {
    // OD-089: the linked debit from Weekly, still pending, pays the bill once, with no pending mark.
    const actual = await read('pending');
    assert.deepEqual(actual.links.map(row => [row.transactionId, cents(row.actual)]), [[actual.localId, CENTS]],
      'pending: one receipt for the right bill');
    assert.equal(actual.bill.stackBillPaid, true, 'pending: counts as paid');
    assert.equal(cents(actual.bill.remaining), 0);
    assert.match(actual.cardRow, /aria-label="Paid"/);
    assert.doesNotMatch(actual.cardRow, /sc-pend/);
    assert.deepEqual(actual.owners, [], 'pending: the linked debit does not also enter Budget');
    assert.equal(actual.surplus, baseline.surplus, 'pending: it replaces the scheduled bill deduction, not an extra one');
  }
  for (const mode of ['original', 'category-and-tag', 'wrong-item']) {
    const actual = await read(mode);
    assert.deepEqual(actual.links, [], mode + ': no qualifying posted recurring link');
    assert.equal(actual.bill.stackBillPaid, false);
    assert.equal(cents(actual.bill.remaining), CENTS);
    assert.doesNotMatch(actual.cardRow, /aria-label="Paid"/);
    assert.deepEqual(actual.owners, ['other-spending'], mode + ': the unproved debit keeps its separate allocation');
  }
}

module.exports = { proveBillPaidFromAnotherAccount };
