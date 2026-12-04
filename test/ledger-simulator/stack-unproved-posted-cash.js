'use strict';

const assert = require('node:assert/strict');
const { build } = require('./habits');
const { terms } = require('./household');
const { replay } = require('./replay');

// #1758: a posted Bills debit with a generic Transfer category and no proved
// other side costs the household its posted amount. Until it posts, it is
// not a held outflow. The simulator journal records the cash movement.
async function proveStackUnprovedPostedCash() {
  const seed = 37;
  const day = 5;
  const posted = build(seed, 'etransfer-out', day);
  const debit = posted.rows[0];
  debit.payee = 'Invented bank debit';
  // Start the follow-up case in deficit on both surfaces.
  debit.cents = posted.entries[0].cents = 175000;
  const pending = { ...posted, entries: [], rows: [{ ...debit, pending: true }] };
  const clean = (await replay(seed, day, [])).view;
  assert.ok(clean.qualified);

  for (const [label, event, cents] of [['pending', pending, 0], ['posted', posted, debit.cents]]) {
    const { view } = await replay(seed, day, [event]);
    assert.ok(view.qualified, label);
    assert.equal(view.amounts.bad, clean.amounts.bad - cents, label + ': Classic cash deduction');
    assert.equal(view.amounts.surplus, clean.amounts.surplus - cents, label + ': Stack cash deduction');
    assert.deepEqual(view.unassignedCashRows.filter(row => row.id === debit.id).map(row => row.cents),
      cents > 0 ? [cents] : [], label + ': Other contains at most one posted debit');
    assert.ok(!view.heldRows.some(row => row.id === debit.id), label + ': no second held deduction');
  }

  const baseline = (await replay(seed, day, [posted])).view;
  const initialDeficit = clean.amounts.bad - debit.cents;
  assert.ok(initialDeficit < 0 && baseline.amounts.surplus === initialDeficit);
  const mortgage = build(seed, 'etransfer-out-noted', day);
  const [outflow] = mortgage.rows;
  const categoryId = 22903;
  Object.assign(outflow, { label: 'Mortgage', payee: 'Invented merchant', notes: null, raw: { category_id: categoryId } });
  mortgage.configure = w => w.categories.push({ id: categoryId, name: 'Mortgage', is_income: false, exclude_from_totals: false });
  const events = [posted, mortgage];
  const { raw, view } = await replay(seed, day, events);
  const entriesFor = (rows, id) => rows.filter(row => row.id === id).map(({ cents, reason }) => [cents, reason]);
  const expected = initialDeficit - mortgage.entries[0].cents;
  assert.ok(view.qualified && !view.retained);
  assert.deepEqual(entriesFor(view.unassignedCashRows, outflow.id), [[outflow.cents, 'mortgage-labelled-debit']]);
  assert.equal(view.amounts.cash, baseline.amounts.cash - outflow.cents);
  assert.equal(view.amounts.bad, expected);
  assert.equal(view.amounts.surplus, expected, 'both deficit publications count the posted non-transfer debit once');

  const unseen = (await replay(seed, day, events, 'missing-balance')).view;
  assert.ok(!unseen.qualified && !unseen.retained);
  assert.deepEqual([unseen.amounts.bad, unseen.amounts.surplus], [null, null]);
  const retained = (await replay(seed, day + 1, events, 'missing-balance', raw)).view;
  assert.ok(!retained.qualified && retained.retained && retained.sourceDay === day);
  assert.deepEqual([retained.amounts.bad, retained.amounts.surplus], [expected, expected]);

  const authorization = { ...mortgage, entries: [], rows: [{ ...outflow, pending: true }] };
  const authorized = (await replay(seed, day, [posted, authorization])).view;
  assert.ok(authorized.qualified);
  assert.equal(authorized.amounts.cash, baseline.amounts.cash, 'an authorization moves no posted cash');
  assert.deepEqual(entriesFor(authorized.heldRows, outflow.id), [[outflow.cents, 'mortgage-labelled-debit']]);
  assert.equal(authorized.amounts.bad, expected, 'Classic still reserves the pending debit');
  assert.equal(authorized.amounts.surplus, initialDeficit, 'the posted deduction excludes the authorization');

  // The scheduled minimum already has its own deduction. Only the excess of
  // the one journal transfer belongs to this held row on the same pay period. A transfer to the household's own
  // line of credit is not spending (Rule 17), so the excess stays held, not under Other.
  const line = build(seed, 'line-payment', day);
  const minimum = terms(seed).lineMin;
  const excess = 1730;
  for (const row of [...line.rows, ...line.entries]) row.cents = Math.sign(row.cents) * (minimum + excess);
  line.transfers[0].cents = minimum + excess;
  const paid = (await replay(seed, day, [posted, line])).view;
  assert.ok(paid.qualified);
  const due = paid.bills.find(bill => bill.id === 'sim-line-minimum');
  assert.deepEqual([due.amount, due.remaining], [minimum, 0]);
  assert.deepEqual(entriesFor(paid.heldRows, line.transfers[0].debit), [[excess, 'heloc-payment-above-minimum']]);
  assert.equal(paid.amounts.bad, initialDeficit - excess);
  assert.equal(paid.amounts.surplus, initialDeficit - excess, 'deduct the residual, never the full payment twice');
}

module.exports = { proveStackUnprovedPostedCash };
