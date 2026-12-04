'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { build } = require('./habits');
const { date } = require('./household');
const { replay } = require('./replay');

async function proveStackUnexplainedOutflows() {
  const seed = 37;
  const day = 5;
  const clean = (await replay(seed, day, [])).view;
  const nextDay = (await replay(seed, day + 1, [])).view;
  assert.ok(clean.qualified && nextDay.qualified);
  for (const descriptor of ['SEND E-TFR', 'ATM W/D']) {
    const event = build(seed, 'etransfer-out', day);
    const [debit] = event.rows;
    debit.payee = descriptor;
    const { raw, view: held } = await replay(seed, day, [event]);
    assert.ok(held.qualified, descriptor);
    assert.equal(held.amounts.bad, clean.amounts.bad - debit.cents, descriptor + ': Classic holds the debit once');
    assert.equal(held.amounts.surplus, clean.amounts.surplus - debit.cents, descriptor + ': Stack holds the debit once');
    assert.deepEqual(held.buys.filter(row => row.id === debit.id).map(row => [row.owner, row.cents]),
      [['other-spending', debit.cents]], descriptor + ': one Budget owner before classification');
    assert.ok(!held.heldRows.some(row => row.id === debit.id), descriptor + ': never a second held deduction');

    const explained = { ...event, rows: [{ ...debit, label: 'Groceries', notes: 'item: invented groceries' }] };
    const { view: resolved } = await replay(seed, day + 1, [explained], null, raw);
    assert.ok(resolved.qualified && !resolved.retained && !resolved.heldRows.some(row => row.id === debit.id),
      descriptor + ': a fresh explanation releases its hold');
    assert.deepEqual(resolved.buys.filter(row => row.id === debit.id).map(row => row.owner),
      ['groceries'], descriptor + ': the explained debit moves to Groceries, never both');
    assert.equal(resolved.amounts.surplus, nextDay.amounts.surplus, descriptor + ': the existing grocery reserve covers it');
  }

  const topup = build(seed, 'topup', day);
  const moved = await replay(seed, day, [topup]);
  const { data } = moved.raw;
  const moves = Forecast.householdInternalMovements(data.plan, Forecast.budgetRecommendInputs(data, {}))
    .filter(move => move.date === date(day));
  assert.ok(moved.view.qualified);
  assert.equal(moves.length, topup.transfers.length, 'both posted legs prove each own-account transfer');
  assert.ok(moves.every(move => move.destinationTransactionId && move.householdAssetDelta === 0));
  assert.equal(moved.view.amounts.bad, clean.amounts.bad, 'proved own transfers stay neutral in Classic');
  assert.equal(moved.view.amounts.surplus, clean.amounts.surplus, 'proved own transfers stay neutral in Stack');
}

module.exports = { proveStackUnexplainedOutflows };
