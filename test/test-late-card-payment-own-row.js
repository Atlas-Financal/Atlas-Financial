'use strict';
/* A card payment the ledger lists only after its period was saved is told by its own row, never by the amount of another one. Hand figures; 800 in every
 * period with nothing else. hand = [December running, finished, January running, finished, the period after]. Invented data only.
 * Named, not cured: an early minimum payment whose note names no known card, beside an equal late one on another card, reads 40 too low (720 for 760) and
 * waits with its save. Two such payments that are both listed in time do the same on main (OD-044: two candidates count toward nothing).
 * `node test/test-late-card-payment-own-row.js` */
const { pay, CARD: C, CARD2: D, PAY_DOWN: P, BILLS, SAVINGS } = require('./lib/late-card-payment/household');
const late = { from: '2027-01-02' }, on = '2027-01-04', quiet = [800, 800], due = (...minimums) => ({ minimums });
const noted = rows => rows.map(row => (row.notes ? { ...row, notes: 'card payment: Travel Visa' } : row));
// The same payment, listed from January 4 under another date.
const again = (amount, was, is) => [{ ...pay(C, amount, was, { until: on })[0] }, { ...pay(C, amount, is, { id: 910001, from: on })[0] }, pay(C, amount, was)[1]];
const moved = (amount, date) => [[BILLS, amount, 'TFR-TO ACCT'], [SAVINGS, -amount, 'TFR-FR ACCT']].map(([acct, n, text]) => ({ acct, date, amount: n, payee: 'AB987 ' + text, cat: 'Transfer' }));
require('./lib/late-card-payment/prove')([
  ['listed again, December 18 now December 17', again(100, '2026-12-18', '2026-12-17'), [700, 700, 800, 800, quiet]],
  ['the same, and another 40 late', [...again(100, '2026-12-18', '2026-12-17'), ...noted(pay(D, 40, '2026-12-30', late))], [700, 700, 760, 760, quiet]],
  ['40 of the period before, late', pay(C, 40, '2026-12-16', { from: on }), [800, 800, 760, 760, quiet]],
  // 770 without the late 100. Nobody pays the 30 due on the 10th: its save waits, and the next period holds it once while it runs (card rule,
  // sentence 7). December 18 on has the one of December 10: 800 - 30 = 770. January has its own 30 and the late 100: 800 - 30 - 100 = 670. Its
  // 25 of the other card are met: that statement closed on December 8, and the 25 of December 16 came off then (it was 645). January 15 on: 770.
  ['early payments of another card, 100 late', [...pay(P, 25, '2026-12-08'), ...pay(P, 25, '2026-12-16'), ...pay(C, 100, '2026-12-30', late)], [770, 800, 670, null, [770, 800]], due([D, 10, 30], [P, 10, 25])],
  ['an early minimum of 40, and 40 late on another card', [...noted(pay(D, 40, '2026-12-05')), ...noted(pay(D, 40, '2026-12-31')), ...pay(C, 40, '2026-12-30', late)], [760, 760, 760, 760, quiet], due([D, 5, 40])],
  ['both on one card', [...pay(C, 40, '2026-12-05'), ...pay(C, 40, '2026-12-31'), ...pay(C, 40, '2026-12-30', late)], [760, 760, 760, 760, quiet], due([C, 5, 40])],
  ['a refund noted with the card is not the payment coming back', [...pay(C, 100, '2026-12-30', late), { ...pay(C, 100, '2027-01-06')[0], amount: -100, payee: 'Invented card refund' }], [800, 800, 700, 700, quiet]],
  // Further back than Forecast reads: the page and both savers go on. Its 40 comes off nowhere, as on main.
  ['a payment of October 1, that period moved to Savings', [...moved(800, '2026-10-09'), ...pay(C, 40, '2026-10-01', { from: '2027-01-05' })], [800, 800, 800, 800, quiet], { since: '2026-08-28', closes: ['2026-09-25'] }],
]).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
