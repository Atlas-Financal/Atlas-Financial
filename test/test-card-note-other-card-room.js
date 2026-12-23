'use strict';
/* KNOWN RED, a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * From test/test-td-payment-thank-you.js. 105 leaves Bills with a note that names another card; 80 was bought on Travel Visa and its 25
 * minimum is due. Amendment 3.8: "For one card in one pay period, Atlas holds the larger of the purchases to pay back and the card's
 * minimum payment, never both added together." By hand: 500 - 105 - 80 - 70 groceries left = 245. Today's room takes the 25 off as well:
 * 220, 25 too low, never high. No page prints the amount. The payday shortfall mark reads its status, so within 25 of zero that
 * mark can come on too early.
 *
 * When it is green, make the check in that file exact and delete this one.
 *
 * `node test/test-card-note-other-card-room.js` */
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

let failures = 0;
const names = ['TD Cash Back Visa ...9999', 'TD Personal Credit Card ...9999'];
for (const name of names) {
  const s = run(world([['card', 80, null, 'purchase'],
    ['bills', 105, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: ' + name }],
    ['card', -105, null, 'credit', { category_name: 'Transfer', original_name: 'PAYMENT - THANK YOU' }]]));
  const room = s.period.fromTodayFunding.availableNow, pass = room === 245;
  if (!pass) failures++;
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  the note names ${name}: Travel Visa is held once, room 245 (got ${room})`);
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} one card, one hold beside a payment to another card (${names.length - failures}/${names.length})`);
if (failures) process.exit(1);
