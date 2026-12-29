'use strict';
// Invented rows through the observer, Live, Forecast and the Stack page (#2307, Credit, job A).
// A posted fee in an unmapped category counts once in Other spending.
// Under 3.7 it fits inside the shared allowance even without a planned Other target.
// Credit must still identify the charge without deducting it again.
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

const FEE = 12;
const fee = ['card', FEE, '2026-10-02', 'purchase', { payee: 'Invented bank', category_name: 'Invented Fee Category' }];
const plannedOther = x => {
  const categories = x.data.plan.budget.categories;
  let other = categories.find(c => c.id === 'other-spend');
  if (!other) { other = { id: 'other-spend', label: 'Other spend', class: 'essential', from: [], ownerLine: 'Other spend' }; categories.push(other); }
  other.plannedMonthly = null; other.plannedPayday = 450; other.targetEffectiveFrom = '2026-09-25'; other.targetSource = 'owner-stated-2026-10-04';
};

async function read(rows, edit) {
  const x = world(rows, { asOf: '2026-10-03', minimumDate: '2026-09-25', edit(example) {
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
    example.data.debts = example.data.debts.filter(debt => debt.id === 'travelvisa');
    edit?.(example);
  } });
  const { data, error } = Live.fromObservation(x);
  assert.equal(error, undefined);
  const page = await loadStackPage({ data });
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const line = view.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  return { hold: view.budgetHold, after: view.balanceAfterDeductions, line };
}

(async () => {
  // Without the fee, then with it, so every figure is a difference against the same fixture.
  const noFee = await read([]);
  const raised = await read([fee]);
  assert.equal(raised.line.spent.amount, FEE, 'the fee is a card charge for Credit');
  assert.ok(raised.line.spent.reasons.includes('charge-category-unconfirmed'));
  assert.equal(raised.hold - noFee.hold, 0, 'the fee fits within the shared plan'); // 3.7
  // The fixture's minimum of 25, due Sep 25 and never paid, is held in this period (OD-055, #2719). One card, one hold (3.8): paying the 25
  // also repays the fee of 12 the pot holds already, so 25 - 12 = 13 is left of it: 850 - 25 = 825 without the fee, 850 - 13 = 837 with it.
  assert.deepEqual([noFee.after, raised.after], [825, 837], 'no extra deduction within the pot'); // 3.7 and 3.8
  assert.equal(raised.line.deduction.amount, 25 - FEE, 'Credit deducts none of it again');
  assert.equal(raised.line.deduction.alreadyCounted, FEE);

  // Control: a planned Other hold already larger than the fee. The hold is the larger of planned and actual,
  // so the fee fits inside it and nothing more is deducted, yet Credit still deducts none of it.
  const plannedNone = await read([], plannedOther);
  const fits = await read([fee], plannedOther);
  assert.equal(fits.hold, plannedNone.hold, 'a fee inside the planned Other hold changes no hold');
  assert.equal(fits.after - plannedNone.after, FEE, 'and only the rolled minimum makes room for it, as above');
  assert.equal(fits.line.deduction.amount, 25 - FEE);
  assert.equal(fits.line.deduction.alreadyCounted, FEE, 'Credit still counts the fee as already held above it');
  console.log('Posted unmapped card fee: held once in Other spending, never deducted again through Credit');
})().catch(e => { console.error(e); process.exit(1); });
