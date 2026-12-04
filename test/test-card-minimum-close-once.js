'use strict';
// Superseded by D12 / OD-088. #1829 followed desk ruling (E): a purchase already in the Budget satisfied the card
// minimum, so the close dropped that minimum. OD-088 keeps an unpaid minimum in the close until a posted payment
// lands. The purchase does not cancel it. This suite now expects that rule. The hand-ledger proof is the simulator
// case (invented card-coverage world, every figure worked by hand).
// Invented data only. `node test/test-card-minimum-close-once.js`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { proveCardMinimumCloseOnce } = require('./ledger-simulator/card-minimum-close-once');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

proveCardMinimumCloseOnce();
ok(true, 'hand ledger: 1,325.00 with no purchase, with 80.00, and with 10.00; 1,175.00 beside 300.00');

const IDENTITY_FILE = path.resolve(__dirname, '../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };
const readFile = fs.readFileSync;
fs.readFileSync = function (file, ...args) {
  if (typeof file === 'string' && path.resolve(file) === IDENTITY_FILE) return JSON.stringify(IDENTITY);
  return readFile.call(this, file, ...args);
};
const { world } = require('./fixtures/card-coverage-aggregate-world');
fs.readFileSync = readFile;

function active(rows, synced = true) {
  const x = world(rows, { edit(example) {
    example.identity = IDENTITY;
    if (synced) for (const account of example.payload.accounts) {
      account.last_fetch = example.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = example.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(x);
  const ov = data.liveOverlay;
  const advice = Forecast.recommend(data.plan, x.asOf, { debts: data.debts, currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  return advice.payPeriodViews.filter(view => view.role !== 'lookback');
}

{
  const [v] = active([['card', 80, null, 'purchase']]);
  const terms = v.plannedPeriodCloseTerms;
  ok(!Object.hasOwn(terms, 'cardRepaymentAdjustment')
    && !Object.hasOwn(v.predictedEndingBalanceTerms, 'cardRepaymentAdjustment'),
    'an unpaid minimum beside a budgeted purchase is not cancelled by a credit adjustment', JSON.stringify(terms));
  ok(terms.identity === 'opening-plus-income-minus-bills-budget-and-annual-savings',
    'the close identity keeps the minimum inside the bill load', terms.identity);
  const sum = terms.opening + terms.incomeAdded - terms.periodBillLoad - terms.budgetHold - terms.annualSavingsNeed;
  ok(Math.round(sum * 100) === Math.round(v.plannedPeriodClose * 100), 'the close terms sum to the close', String(sum));
  ok(v.plannedPeriodClose === 1325, 'the close is 500 + 1,000 − 25 − 150 = 1,325.00', String(v.plannedPeriodClose));
}
{
  const [v] = active([]);
  ok(!Object.hasOwn(v.plannedPeriodCloseTerms, 'cardRepaymentAdjustment')
    && v.plannedPeriodCloseTerms.identity === 'opening-plus-income-minus-bills-budget-and-annual-savings',
    'no card charges: no card term, the identity unchanged', JSON.stringify(v.plannedPeriodCloseTerms));
}
for (const rows of [[], [['card', 80, null, 'purchase']]]) {
  for (const synced of [true, false]) {
    const vs = active(rows, synced);
    for (const v of vs.slice(0, 3)) {
      // The close is never surer than the card term it carries: where Balance After Deductions is estimated because of
      // the card targets, so is the close (missing evidence never gains trust; #1573 option (c)).
      if (v.balanceAfterDeductionsTrust === 'estimated' && v.plannedPeriodClose != null) {
        ok(v.plannedPeriodCloseTrust === 'estimated', 'close trust no surer than Balance After Deductions ('
          + v.role + ' ' + v.start + ', ' + rows.length + ' card rows, synced ' + synced + ')', v.plannedPeriodCloseTrust);
      }
    }
  }
}
console.log('PASS test-card-minimum-close-once (' + checks + ' checks)');
