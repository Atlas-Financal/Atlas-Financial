'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');

function proveDebtAmountAdmission() {
  const asOf = '2026-01-02';
  const plan = {
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    opening: { asOf },
    startingCash: { breakdown: [{ id: 'chequing-a', value: 2000 }, { id: 'chequing-b', value: 0 }] },
    income: [], obligations: [], bills: [], budget: { categories: [] }, commitments: [],
  };
  const makeDebts = (balance, pending, limit) => Object.freeze([
    Object.freeze({ id: 'example-card', label: 'Example card', kind: 'card', balance, pending, limit, rate: 0 }),
  ]);
  const numeric = makeDebts(92, 2, 100);
  const text = makeDebts(' 92 ', '2', '100');
  for (const debts of [numeric, text]) {
    // Independent ledger: 92 posted plus 2 pending is 94, leaving 6 against 100.
    const opts = Object.freeze({ weeklyVariable: 0, debts });
    const { extraDebt } = Forecast.paydayAllocation(plan, asOf, opts);
    assert.equal(extraDebt.absorbable, 94, 'extra principal cannot exceed the known amount owed');
    assert.equal(extraDebt.allocated, 94, 'sufficient cash can repay all of that amount');
    const { used, available } = Forecast.utilisation(debts).rows[0];
    assert.deepEqual([used, available], [94, 6], 'positional input agrees with options input');
    const inputs = Forecast.budgetRecommendInputs(Object.freeze({ plan, debts }));
    assert.deepEqual([inputs.debts[0].balance, inputs.debts[0].pending, inputs.debts[0].limit], [92, 2, 100],
      'the shared Stack and assistant adapter receives numeric values');
  }
  assert.equal(Forecast.budgetRecommendInputs({ plan, debts: numeric }).debts, numeric);
  assert.deepEqual(text, makeDebts(' 92 ', '2', '100'), 'the caller retains the unmodified source evidence');
  assert.equal(Forecast.budgetRecommendInputs({ plan, debts: makeDebts(' ', null, 100) }).debts[0].balance, ' ',
    'blank evidence is not admitted as zero');
}

module.exports = { proveDebtAmountAdmission };
if (require.main === module) proveDebtAmountAdmission();
