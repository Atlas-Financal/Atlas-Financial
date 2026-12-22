'use strict';
// Several payments to one card, each cent that left Bills counted once (Amendments 3.3, 3.8 and 3.11), where two repairs meet. Invented data, hand
// figures, in the world of card-reversed-payment-replaced: pay 1000, groceries 150, this card's minimum 160, the second card's 50.
const assert = require('node:assert/strict');
const { read, sent, receipt, reversal } = require('./ledger-simulator/card-reversed-payment-replaced');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const History = require('../scripts/private-period-history');
const NAME = 'Triangle Mastercard', back = 'AB123 PAYMENT REVERSED';
const byHand = (amount, date) => [['bills', amount, date, 'cash', { payee: 'CAN TIRE MC', original_name: 'CAN TIRE MC',
  category_name: 'Credit Card Payment', notes: 'card payment: ' + NAME }]];
const withFeed = (amount, date) => [sent(amount, date), receipt(amount, date)];
const bankCredit = (amount, date) => ['bills', -amount, date, 'cash', { payee: back, original_name: back, category_name: 'Transfer' }];
const plain = row => { row[4] = { ...row[4] }; delete row[4].notes; return row; };
let checks = 0;
const same = (got, hand, label) => { assert.deepEqual(got, hand, label); checks += hand.length; console.log('  PASS  ' + label); };

// 1. A pay-down card with a payment the card returned, beside payments that stand. The pay is still to come: nothing paid is -360 and 640 left. Cash comes
// back only with the bank's own credit.
async function returned() {
  for (const [card, options, pay] of [['a manual card', { card: 'triangle', payDownOnly: ['triangle', 'mbna'] }, byHand],
    ['a card with a feed', { payDownOnly: ['travelvisa', 'mbna'] }, withFeed]]) {
    const extra = [...pay(160, '2026-09-19'), ...pay(15, '2026-09-24')];
    const again = [...pay(160, '2026-09-19'), reversal(160, '2026-09-20'), ...pay(160, '2026-09-24')];
    for (const [label, rows, hand] of [
      ['160 and 15 paid: 15 beyond', extra, [-375, 625]],
      ['a return of 100 that ties to no payment gives nothing back', [...extra, reversal(100, '2026-09-25')], [-375, 625]],
      ['160 returned by the card only, 160 paid again: the first is still gone', again, [-520, 480]],
      ['the same with the bank credit: only the second counts, for the minimum', [...again, bankCredit(160, '2026-09-21')], [-360, 640]],
    ]) { const { page } = await read(rows, options); same([page.surplus, page.left], hand, card + ', ' + label); }
  }
}
// 2. An everyday card paid on the last day of a pay period (10-01) and again in the next, where its minimum is due. The first payment left in the period
// before. This period: 1000 - 150 - 50 = 800, less what Bills sends the card now, or the part of the minimum neither payment met, beyond the pot.
async function acrossPayday() {
  const before = (amount, ...rows) => [...withFeed(amount, '2026-10-01'), ...rows], now = amount => withFeed(amount, '2026-10-02');
  const bought = ['card', 40, '2026-10-02', 'purchase'];
  for (const [label, rows, hand] of [['160 before, nothing now', before(160), 800], ['160 before, 160 now', before(160, ...now(160)), 640],
    ['160 before, 150 now', before(160, ...now(150)), 650], ['100 before, 20 now: 60 is still held', before(100, ...now(20)), 740],
    ['160 before, 40 bought and 160 paid now: the 40 is in the pot', before(160, bought, ...now(160)), 680]]) {
    const { page } = await read(rows, { asOf: '2026-10-04', due: '2026-10-10', dueTwo: '2026-10-12' });
    same([page.surplus, page.left], [hand, hand], 'across payday, ' + label);
  }
}
// 3. The saved close of a period with two payments of 160, one without a note: 1000 - 150 - 50 - 160 - 160 = 480, on both saved figures.
function closing() {
  const E = 'Invented employer', on = '2026-10-02', id = (row, n) => { row[4] = { ...row[4], id: 20000 + n }; return row; };
  const two = (amount, date) => [sent(amount, date), receipt(amount, date)].map((row, i) => { row[4] = { ...row[4] };
    if (i) row[0] = 'card2'; else row[4].notes = 'card payment: MBNA'; return row; });
  const rows = [sent(160, '2026-09-21'), receipt(160, '2026-09-21'), plain(sent(160, '2026-09-22')), receipt(160, '2026-09-22'), ...two(50, '2026-09-25'),
    ...['2026-09-18', on].flatMap(date => [['bills', -1000, date, 'cash', { payee: E, original_name: E, category_name: 'Payroll', is_income: true }],
      ['bills', 150, date, 'purchase', {}]])].map(id);
  const x = world(rows, { asOf: on, minimumDate: '2026-09-28', twoCards: true, savingsOpening: 1000, identity: { billPaymentPayees: [],
    rules: [{ eventId: 'payroll', payeePattern: E, atlasAccountId: 'chequing-a', direction: 'credit' }] } });
  const plan = x.data.plan, first = plan.obligations[0];
  plan.income[0].payeePattern = E; first.amount = 160;
  plan.obligations.push({ ...first, id: 'second', label: 'Second invented minimum', debtId: 'mbna', amount: 50, date: '2026-09-29' });
  plan.startingCash.breakdown[0].value = 2000; x.payload.accounts[0].balance += 1500; x.payload.accounts[4].balance += 500; x.data.debts[1].balance = 500;
  for (const account of x.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  x.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }]; x.accountMap.scope = 'acceptance';
  const { content } = History.captureClosing({ data: x.data, payload: x.payload, accountMap: x.accountMap, identity: x.identity, periods: [] },
    { now: () => new Date(x.payload.fetchedAt) });
  same([content.sourceCompleteness.status, content.publication.closeStackSurplus?.amount, content.publication.balanceAfterDeductions],
    ['complete', 480, 480], 'a saved close with one unnamed payment: Surplus and Balance After Deductions');
}

(async () => { await returned(); await acrossPayday(); closing(); console.log(checks + ' checks passed'); })()
  .catch(error => { console.error(error); process.exitCode = 1; });
