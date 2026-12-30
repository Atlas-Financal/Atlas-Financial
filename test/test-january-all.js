'use strict';
/* The January changes (#2787) and the rule for money that comes back (#2785) on one tree: every cent once. Each has its own households; here are ones where
 * both speak about the same money. 800 in every period with nothing else. `late`: the ledger lists the row only on January 2, after December was saved.
 * hand = [December running, December finished, January running, January finished, [the period after, running and finished]], worked out before it was
 * played; null = the page of December then says something else than its record. Both savers, a new start in between.
 * The late card payment (#2824) is not on this tree; seven more households wait for it on agent/january-all-with-late-payment.
 * `node test/test-january-all.js` */
const { pay, buy, BILLS, CARD: C, CARD2: D } = require('./lib/late-card-payment/household');
const { otherAccountOrLine } = require('../public/forecast').classifyCurrentPeriodTransaction.MONEY_BACK_QUESTIONS;
const late = { from: '2027-01-02' }, quiet = [800, 800], back = (card, amount, date, more) => ({ ...buy(card, amount, date, more), amount: -amount });
// Own money the ledger files as a card payment (#2786).
const own = (date, amount, more) => ({ acct: BILLS, date, amount, payee: 'QW101 TFR-TO 7000003', cat: 'Credit Card Payment', ...more });
// Question 2 of the paper on money that comes back: does a return on another card count? Until the owner answers, such a household reads as before.
// The second figures of those paid late need #2824 as well.
const asks = (name, rows, before, hand) => [name + ' (question 2)', rows, otherAccountOrLine ? hand : before];
const usual = [800, 800, 800, 800, quiet];
module.exports = [
  // The card is still owed what came back elsewhere; who pays it pays it once.
  asks('back on another card, the card paid in time', [buy(C, 100, '2026-12-20'), back(D, 100, '2026-12-26'), ...pay(C, 100, '2026-12-28')], usual, [700, 700, 800, 800, quiet]),
  asks('back on another card, the card paid late', [buy(C, 100, '2026-12-20'), back(D, 100, '2026-12-26'), ...pay(C, 100, '2026-12-28', late)], usual, [800, 800, 700, 700, quiet]),
  asks('half back on another card, the card paid whole and late', [buy(C, 100, '2026-12-20'), back(D, 50, '2026-12-26'), ...pay(C, 100, '2026-12-28', late)], [750, 750, 800, 800, quiet], [750, 750, 750, 750, quiet]),
  asks('purchase, return elsewhere and payment all late', [buy(C, 100, '2026-12-20', late), back(D, 100, '2026-12-26', late), ...pay(C, 100, '2026-12-28', late)], usual, [800, 800, 700, 700, quiet]),
  // The purchase that comes late comes off December's page, 700; its payment then takes nothing more.
  ['a purchase and its payment both late', [buy(C, 100, '2026-12-20', late), ...pay(C, 100, '2026-12-28', late)], [800, null, 800, 800, quiet]],
  ['own money filed as a card payment in time', [own('2026-12-28', 19)], [781, 781, 800, 800, quiet]], // sides: without #2787 twice, 762
];
if (require.main === module) require('./lib/late-card-payment/prove')(module.exports).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
