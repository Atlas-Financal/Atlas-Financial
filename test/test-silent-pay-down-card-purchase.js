'use strict';
// A purchase on a pay-down card with no reading today. The purchase holds that card To confirm, and it sits inside the Budget pot, where it
// counts once (Amendments 3.1-3, 3.7 and 3.8). The card then takes only what its minimum or its payments are beyond it (3.8, 3.11).
// A card row filed as a transfer withholds the amount left (as before), so that world checks Surplus only.
// Invented data. By hand: income 1,000, groceries Budget 150, one pay-down card; a minimum of 25 due now, or nothing due in this period.
const path = require('node:path');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
const { loadStackPage } = require('./lib/budget-page-harness');
const Live = require('../scripts/live-plan');

const odd = 'Invented merchant', bank = 'AB123 TFR-TO C/C', thanks = 'PAYMENT - THANK YOU';
const pay = (amount, receipt = { payee: thanks, original_name: thanks, category_name: 'Transfer' }) => [['bills', amount, null, 'cash',
  { payee: bank, original_name: bank, category_name: 'Transfer', notes: 'card payment: MBNA' }], ['card', -amount, null, 'credit', receipt]];
const buy = (amount, more = {}) => ['card', amount, null, 'purchase', more];
const LATER = '2026-12-08', NOW = undefined;
const WORLDS = [
  ['60 of groceries, nothing due: inside the 150', [buy(60)], LATER, 850],
  ['105 paid beside 60 of groceries, nothing due: 45 more left', [...pay(105), buy(60)], LATER, 805],
  ['the same, the receipt has no words', [...pay(105, {}), buy(60)], LATER, 805],
  ['40 paid beside 60 of groceries, nothing due: it repays them', [...pay(40), buy(60)], LATER, 850],
  ['105 paid beside 60 of groceries, 25 due: 45 more left', [...pay(105), buy(60)], NOW, 805],
  ['60 of groceries, 25 due: the larger, already in the pot', [buy(60)], NOW, 850],
  ['10 of groceries, 25 due: 15 more', [buy(10)], NOW, 835],
  ['200 of groceries, nothing due: the pot itself is 200', [buy(200)], LATER, 800],
  ['60 of groceries and 37 the ledger calls a transfer: the 37 is in no pot', [buy(60), buy(37, { payee: odd, original_name: odd, category_name: 'Transfer' })], LATER, 813, 'Surplus only'],
  ['nothing on the card, 25 due', [], NOW, 825],
];

(async () => {
  let bad = 0;
  for (const [name, rows, minimumDate, hand, only] of WORLDS) {
    const input = world(rows, { card: 'mbna', payDownOnly: ['mbna'], ...(minimumDate ? { minimumDate } : {}) }), { data } = Live.fromObservation(input);
    data.debts = withInventedCards(input.asOf, data.debts);
    const page = await loadStackPage({ data }), view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
    for (const [what, got] of [['Surplus', view.stackSummary.surplus.amount], ...(only ? [] : [['left after deductions', view.balanceAfterDeductions]])]) {
      if (got !== hand) bad += 1;
      console.log((got === hand ? 'ok - ' : 'FAIL - ') + name + ': ' + what + (got === hand ? '' : ' ' + got + ', by hand ' + hand));
    }
  }
  console.log(bad ? bad + ' FAILED in ' + path.basename(__filename) : 'all passed');
  process.exitCode = bad ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
