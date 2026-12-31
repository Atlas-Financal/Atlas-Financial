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
  debit.cents = posted.entries[0].cents = 180000;
  const pending = { ...posted, entries: [], rows: [{ ...debit, pending: true }] };
  const clean = (await replay(seed, day, [])).view;
  assert.ok(clean.qualified);

  // RP-BUDGET re-point, rules 3.3 (an unsorted household outflow sits in Other spending) and 3.7 (one Budget pot: the
  // deduction is max(budgeted, spent) over the pot). Hand values from household.js, seed 37, day 5 (cents):
  //   budgeted = Groceries 30000 + Restaurants 10000 + Fuel/Household/Pets 2713 x 3 = 48139;
  //   spent before the debit = orchard 921 + stall 423 = 1344.
  //   Posted 180000 in Other: the deduction moves by max(48139, 1344 + 180000) - max(48139, 1344) = 181344 - 48139 = 133205.
  //   The unused 46795 of the pot absorbs part of the debit. Pending moves the pot by 0.
  const POT_MOVE = Math.max(48139, 1344 + debit.cents) - Math.max(48139, 1344);
  assert.equal(POT_MOVE, 133205, 'hand value: the posted debit moves the one pot by 1,332.05');

  // Seed-37 cents: pay 201090 less bills (6636 + 1273), Credit
  // (3442 + 8552 + 1103 - 423 already in Budget) and the clean 48139 Budget hold leaves 132368.
  // Amendment 3.7 (AMENDMENTS-EXPORT.md:313,327) adds 133205 to that hold once: 132368 - 133205 = -837.
  const baseline = (await replay(seed, day, [posted])).view;
  assert.deepEqual([baseline.amounts.bad, baseline.amounts.surplus], [-837, -837],
    'the follow-ups start at the exact negative balance on both surfaces');
  assert.ok(baseline.amounts.bad < 0 && baseline.amounts.surplus < 0, 'both starting balances are negative');
  for (const [label, event, cents] of [['pending', pending, 0], ['posted', posted, POT_MOVE]]) {
    const { view } = await replay(seed, day, [event]);
    assert.ok(view.qualified, label);
    assert.equal(view.amounts.bad, clean.amounts.bad - cents, label + ': Classic cash deduction');
    assert.equal(view.amounts.surplus, clean.amounts.surplus - cents, label + ': Stack cash deduction');
    assert.deepEqual(view.unassignedCashRows.filter(row => row.id === debit.id).map(row => row.cents),
      cents > 0 ? [debit.cents] : [], label + ': Other contains at most one posted debit, at its full posted amount');
    assert.ok(!view.heldRows.some(row => row.id === debit.id), label + ': no second held deduction');
  }

  // Each further Other outflow counts in full because spending already exceeds the pot.
  const initialDeficit = clean.amounts.bad - POT_MOVE;
  assert.ok(baseline.amounts.surplus === initialDeficit && baseline.amounts.bad === initialDeficit);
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
  // #2781 (OD-072): a loan payment no bill claims has left from its first day, so Stack reserves it too: the same deficit on both.
  assert.equal(authorized.amounts.surplus, expected, 'Stack takes the pending loan payment off once, as Classic does');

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
