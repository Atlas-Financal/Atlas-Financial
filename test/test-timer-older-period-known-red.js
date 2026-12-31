'use strict';
/* KNOWN RED (#2781), two real faults of the save by the timer alone, no wrong figure. Both need the owner's word before they can be cured: the automatic save
 * may keep nothing but its record and its claim, and may take no older period (ARCHITECTURE.md, "Period-close capture").
 * 1. An older period: once the next one has ended, the timer tries only that (scripts/period-history-auto-capture.js closedPeriod).
 *    Pay 2,000 a period. 100 of December 31 stays pending until January 16 and then posts, linked and dated December 31, while nobody opens the page.
 *    By hand December is 1,900, and the timer should save it from January 17. The control, the same with a page opened, has it.
 * 2. A restart (DOT, comment 8219567386): what the timer has counted is in memory only until somebody opens the page. The 100 is gone on January 2 and
 *    stays away: 2,000, to be saved on January 8. With a new server on January 4, 7, 10 and 13 it begins to count each time and never saves.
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
async function proveTimerCountsOverRestarts() {
  await ready();
  const rows = [row('chequing-b', '2026-12-31', 100, { cat: 'Groceries', payee: 'Invented Grocer', id: 9701, pending: true, until: at('2027-01-02', 8) })];
  const options = { days: span('2026-12-30', '2027-01-14'), visits: date => date < '2027-01-01' };
  const alone = await play(rows, options);
  assert.deepEqual([alone.timer[1], alone.first.timer], [{ amount: 2000, final: true }, '2027-01-08'], 'the control: one server all the time');
  const anew = await play(rows, { ...options, restart: ['2027-01-04', '2027-01-07', '2027-01-10', '2027-01-13'] });
  assert.deepEqual([anew.timer[1], anew.first.timer], [{ amount: 2000, final: true }, '2027-01-08'], 'the same with new servers');
}
module.exports = { proveTimerSavesOlderPeriod, proveTimerCountsOverRestarts };
if (require.main === module) (async () => {
  for (const [name, prove] of [['the timer saves an older period', proveTimerSavesOlderPeriod], ['the timer counts over restarts', proveTimerCountsOverRestarts]]) {
    try { await prove(); console.log('PASS ' + name); } catch (error) { console.error('RED ' + name + '\n' + error.message); process.exitCode = 1; }
  }
})().finally(() => { close(); setTimeout(() => process.exit(), 50).unref(); });
