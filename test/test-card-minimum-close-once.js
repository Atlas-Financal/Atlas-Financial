'use strict';
// #1829, desk ruling (E) (#1573): the planned period close takes a card minimum once, beside the purchases it repays,
// exactly as Balance After Deductions does. The hand-ledger proof is the simulator case (invented card-coverage world,
// every figure worked by hand); this suite runs it under npm test and pins the close's named term and its trust.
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
ok(true, 'hand ledger: 1,325.00 control, 1,350.00 beside an 80.00 purchase, 1,335.00 beside 10.00, 1,200.00 beside 300.00');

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
  ok(terms.cardRepaymentAdjustment === -25 && terms.cardRepaymentAdjustment === v.predictedEndingBalanceTerms.cardRepaymentAdjustment,
    'the close names the same card term Balance After Deductions takes: −25.00', JSON.stringify(terms));
  ok(terms.identity.endsWith('-and-card-repayment-adjustment'), 'the close identity names the card term', terms.identity);
  const sum = terms.opening + terms.incomeAdded - terms.periodBillLoad - terms.budgetHold - terms.annualSavingsNeed
    - terms.cardRepaymentAdjustment;
  ok(Math.round(sum * 100) === Math.round(v.plannedPeriodClose * 100), 'the close terms sum to the close', String(sum));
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
