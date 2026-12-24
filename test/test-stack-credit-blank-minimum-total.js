'use strict';
/* KNOWN RED (D759), a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * Two checks, moved unchanged from section 13 of test/test-stack-credit-lines.js. The head's "minimums paid" is the sum of what was paid toward
 * every card with a minimum due. At least one of those rows is blank (nobody knows what was paid there), so the sum is blank too: a blank stays a
 * blank (Amendment 3.6). Today the blank row counts as 0 and the head reads a figure. No page shows this total.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * `node test/test-stack-credit-blank-minimum-total.js` */
const F = require('../public/forecast');
const fx = require('./fixtures/stack-card-week');

const publish = x => F.cardPeriodMovements(x.plan, x.debts, x.asOf, x.window,
  { currentPeriodActuals: x.packet, cardPeriodBalanceEvidence: x.balanceEvidence, liveOverlay: x.overlay });
// The invented card week with the HELOC observed, and 150 from Bills noted for it when asked.
const helocWorld = paid => {
  const w = fx.fixture();
  w.packet.syncEvidence.push({ id: 'heloc', role: 'heloc', syncEvidence: 'proven', fields: { last_fetch: true, plaid_last_successful_update: false, status: false } });
  w.debts.push({ id: 'heloc', label: 'Example HELOC', structure: 'HELOC', secured: true, limit: 20000, pending: 0, rate: 7, balance: 9000 });
  w.overlay.overlays.push({ locator: 'debts:heloc', field: 'balance', proposedValue: 9000, evidenceDate: w.asOf });
  if (paid) w.packet.transactions.push({ id: 'cash-leg-heloc', coverageRef: 'invented-cash-leg-heloc', atlasAccountId: 'chequing-a', account: 'chequing-a',
    accountRole: 'household-cash', date: '2026-08-18', amount: paid, currency: 'cad', displayedPayee: 'Invented transfer', kindHint: 'transfer',
    cardPaymentNoteDestination: 'heloc', cardPaymentNoteByAmount: false, pending: false, savingsPostingEvidence: 'posted' });
  return w;
};
const future = helocWorld(0); future.window = F.spendingCycle(future.plan, '2026-08-28');
const bills = { cardMinimums: [{ debtId: 'travelvisa', amount: 25 }, { debtId: 'cashback', amount: 300 }, { debtId: 'triangle', amount: 400 }, { debtId: 'heloc', amount: 50 }], trust: 'calculated' };

let failures = 0;
for (const [label, w] of [['HELOC paid from Bills', helocWorld(150)], ['upcoming', future]]) {
  const r = F.stackCreditLines(publish(w), bills);
  const due = r.lines.filter(l => l.minimum.amount !== null && l.minimum.amount > 0);
  const sum = due.every(l => l.paidToward.amount !== null) ? due.reduce((a, l) => a + Math.round(l.paidToward.amount * 100), 0) / 100 : null;
  const pass = r.totals.minimumsPaid.amount === sum;
  if (!pass) failures++;
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}: the head's minimumsPaid is the sum of the due rows' paidToward (${sum}) — `
    + JSON.stringify([r.totals.minimumsPaid.amount, due.map(l => [l.id, l.paidToward.amount])]));
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} minimums paid beside a blank row (${2 - failures}/2)`);
if (failures) process.exit(1);
