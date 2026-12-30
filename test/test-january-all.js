'use strict';
/* The January changes (#2787), the rule for money that comes back (#2785) and the late card payment (#2824) on one tree: every cent once. Each of the
 * three has its own households; here are the ones where two or three of them speak about the same money. The household is lib/late-card-payment's:
 * 800 in every period with nothing else. `late`: the ledger lists the row only on January 2, after December was saved.
 * hand = [December running, December finished, January running, January finished, [the period after, running and finished]], worked out before it was
 * played; null = the page of December then says something else than its record, named beside it. Both savers, a new start in between.
 *   sides  what goes wrong when one of the three is taken away
 * Known and not cured (accepted for this version): 100 bought and given back in December, the return filed as a transfer after the save, and 40 paid to
 * that card late. By hand January is 760; it shows 800, so 40 too high. #2824 alone shows the same.
 * `node test/test-january-all.js` */
const { pay, buy, BILLS, WEEKLY, SAVINGS, CARD: C, CARD2: D } = require('./lib/late-card-payment/household');
const { otherAccountOrLine } = require('../public/forecast').classifyCurrentPeriodTransaction.MONEY_BACK_QUESTIONS;
const late = { from: '2027-01-02' }, quiet = [800, 800], back = (card, amount, date, more) => ({ ...buy(card, amount, date, more), amount: -amount });
// The bank's own move between two accounts, told by their last digits (#2766); own money the ledger files as a card payment (#2786).
const move = (date, amount, more) => [[WEEKLY, amount, 'PTS TO: 00456128391'], [SAVINGS, -amount, 'PTS FRM: 00456125274']].map(([acct, n, bank]) => ({ acct, date, amount: n, payee: 'Invented transfer', bank, cat: null, ...more }));
const own = (date, amount, more) => ({ acct: BILLS, date, amount, payee: 'QW101 TFR-TO 7000003', cat: 'Credit Card Payment', ...more });
// A bill of 120 due on the 10th; December 10 lies in the period before, which took what was paid by its end.
const BILL = { bills: [{ id: 'waste', label: 'Invented Waste', payee: 'Invented Waste', amount: 120, day: 10, frequency: 'monthly', confidence: 'confirmed', payingAccount: BILLS }] };
const waste = (date, amount, more) => ({ acct: BILLS, date, amount, payee: 'Invented Waste', cat: 'Utilities', rec: 7001, ...more }), large = [waste('2026-11-10', 120), waste('2026-12-10', 103), waste('2027-01-10', 120)];
// Question 2 of the paper on money that comes back: does a return on another card count? Until the owner answers, such a household reads as before.
const asks = (name, rows, before, hand) => [name + ' (question 2)', rows, otherAccountOrLine ? hand : before];
const usual = [800, 800, 800, 800, quiet];
module.exports = [
  // The return and the late payment. The card is still owed what came back elsewhere; who pays it pays it once.
  ['back on its own card in time, 40 paid late', [buy(C, 100, '2026-12-20'), back(C, 100, '2026-12-26'), ...pay(C, 40, '2026-12-28', late)], [800, 800, 760, 760, quiet]],
  asks('back on another card, the card paid in time', [buy(C, 100, '2026-12-20'), back(D, 100, '2026-12-26'), ...pay(C, 100, '2026-12-28')], usual, [700, 700, 800, 800, quiet]),
  asks('back on another card, the card paid late', [buy(C, 100, '2026-12-20'), back(D, 100, '2026-12-26'), ...pay(C, 100, '2026-12-28', late)], usual, [800, 800, 700, 700, quiet]),
  asks('half back on another card, the card paid whole and late', [buy(C, 100, '2026-12-20'), back(D, 50, '2026-12-26'), ...pay(C, 100, '2026-12-28', late)], [750, 750, 800, 800, quiet], [750, 750, 750, 750, quiet]),
  asks('purchase, return elsewhere and payment all late', [buy(C, 100, '2026-12-20', late), back(D, 100, '2026-12-26', late), ...pay(C, 100, '2026-12-28', late)], usual, [800, 800, 700, 700, quiet]),
  // sides: with #2824 alone January runs at 710.
  ['40 paid late, and in January a purchase that comes back on another card', [...pay(C, 40, '2026-12-30', late), buy(C, 50, '2027-01-05'), back(D, 50, '2027-01-07')], [800, 800, 760, 760, quiet]],
  // The purchase that comes late comes off December's page, 700; its payment then takes nothing more.
  ['a purchase and its payment both late', [buy(C, 100, '2026-12-20', late), ...pay(C, 100, '2026-12-28', late)], [800, null, 800, 800, quiet]],
  ['a purchase late, and a payment late on another card', [buy(C, 40, '2026-12-28', late), ...pay(D, 40, '2026-12-30', late)], [800, null, 760, 760, quiet]], // December's page 760
  // The late payment and #2787. sides: without #2787 December's page reads 750.
  ['the bank\'s own move late, and 40 paid late', [...move('2026-12-28', 50, late), ...pay(C, 40, '2026-12-30', late)], [800, 800, 760, 760, quiet]],
  ['own money filed as a card payment late, and 40 paid late', [own('2026-12-28', 19, late), ...pay(C, 40, '2026-12-30', late)], [800, 800, 741, 741, quiet]],
  ['own money filed as a card payment in time', [own('2026-12-28', 19)], [781, 781, 800, 800, quiet]], // sides: without #2787 twice, 762
  // The rest of the bill of December 10: 17 in December. January holds the next bill, 120. sides: without #2787 December's page reads 800 again.
  ['the late rest of a bill, and 40 paid late', [...large, waste('2026-12-22', 17), ...pay(C, 40, '2026-12-30', late)], [783, 783, 640, 640, quiet], BILL],
  ['the rest of a bill and 40 paid, both late', [...large, waste('2026-12-22', 17, late), ...pay(C, 40, '2026-12-30', late)], [800, null, 640, 640, quiet], BILL], // December's page 783
];
if (require.main === module) require('./lib/late-card-payment/prove')(module.exports).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
