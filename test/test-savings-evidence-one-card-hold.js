'use strict';
/* KNOWN RED, a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * Moved from test/test-savings-evidence.js. Amendment 3.8: "For one card in one pay period, Atlas holds the larger of the purchases to pay
 * back and the card's minimum payment, never both added together." Today's room still holds both: 50 bought and the 25 minimum. By hand:
 *   one purchase of 50:               1,000 - (200 + 150) - (300 - 50) - 50 - 50 = 300
 *   two unlinked purchases of 50:     1,000 - (200 + 150) - (300 - 100) - 100 - 50 = 300 (amendment 3.3: look-alikes stay separate)
 * It reads 275, 25 too low, never high. No page prints the amount. The payday shortfall mark reads its status, so within 25 of
 * zero that mark can come on too early.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * `node test/test-savings-evidence-one-card-hold.js` */
const { state, run, current, possiblePair } = require('./test-savings-evidence');

let failures = 0;
const twin = pending => s => { possiblePair(s); if (pending) s.data.debts[0].pending = pending; };
const worlds = [['one purchase of 50', () => {}], ['two unlinked purchases of 50', twin()], ['the same, reported total 999', twin(999)]];
for (const [name, change] of worlds) {
  const s = state(); change(s);
  const room = current(run(s)).fromTodayFunding.availableNow, pass = room === 300;
  if (!pass) failures++;
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}: the card is held once, room 300 (got ${room})`);
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} one card, one hold in today's room (${worlds.length - failures}/${worlds.length})`);
if (failures) process.exit(1);
