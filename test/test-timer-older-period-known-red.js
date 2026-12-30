'use strict';
/* KNOWN RED (#2781), real fault, no wrong figure: a finished period that waited for the bank past the next payday is never saved by the timer again. It
 * tries only the period that ended last (scripts/period-history-auto-capture.js closedPeriod); an older one needs somebody to open the page.
 * Pay 2,000 a period. 100 of December 31 stays pending until January 16 and then posts, linked and dated December 31, while nobody opens the page.
 * By hand December is 1,900, and the timer should save it from January 17. The control, the same with a page opened, has it.
 * `node test/test-timer-older-period-known-red.js` */
const assert = require('node:assert/strict');
const { at, row, play, span, ready, close } = require('./lib/two-savers');
async function proveTimerSavesOlderPeriod() {
  await ready();
  const shop = { cat: 'Groceries', payee: 'Invented Grocer' }, posts = at('2027-01-16', 8);
  const rows = [row('chequing-b', '2026-12-31', 100, { ...shop, id: 9701, pending: true, until: posts, plaid: 'h' }),
    row('chequing-b', '2026-12-31', 100, { ...shop, id: 9702, from: posts, plaid: 'p', pplaid: 'h' })];
  const got = await play(rows, { days: span('2026-12-30', '2027-01-20'), timerVisits: date => date < '2027-01-01' });
  assert.deepEqual(got.refresh[1], { amount: 1900, final: true }, 'the control: a refresh saves it');
  assert.deepEqual(got.timer[2], { amount: 2000, final: true }, 'the control: the timer saves January');
  assert.deepEqual(got.timer[1], { amount: 1900, final: true }, 'the timer saves December too, once the bank has decided');
}
module.exports = { proveTimerSavesOlderPeriod };
if (require.main === module) proveTimerSavesOlderPeriod().then(() => console.log('PASS the timer saves an older period'))
  .catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { close(); setTimeout(() => process.exit(), 50).unref(); });
