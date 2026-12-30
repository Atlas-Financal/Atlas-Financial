'use strict';
/* #2741. A card bill a week late beside bank bills paid off their day, through the real refresh and both savers. The server refuses a reading when its own
 * copy gives another order of the bills; then the page stands still and the finished period is never saved. So every reading is counted here.
 * Invented household (test/lib/refresh-household): the same one with and without a card bill of 20, due October 17 and paid October 24, in the
 * period October 16 to 29, beside the gym bill of 45, due October 22 and paid from the bank on October 24. By hand: every figure with it is 20 lower. `node test/test-one-order-of-bills-saves.js` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
identity.rules.unshift({ eventId: 'stream', payeePattern: 'Invented Stream', atlasAccountId: 'cashback', direction: 'debit' });
delete identity.rules.find(rule => rule.eventId === 'gym').lunchMoneyItemNames;
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

const count = { kept: 0, refused: 0 }, apply = driver.Live.applyForServer;
driver.Live.applyForServer = (canonical, env, options) => apply(canonical, env, options?.onObservation && !options.evidence
  ? { ...options, onObservation(check) { if (check.qualified) count[check.evidence ? 'kept' : 'refused']++; options.onObservation(check); } } : options);

const PERIOD = { start: '2026-10-16', end: '2026-10-29' };
const row = (acct, date, cents, cat, payee) => ({ acct, date, cents, cat, payee, from: date < H.START ? 0 : at(date, 8) });

async function figures(withStream) {
  const rows = rowsFor({ drop: event => ['bill', 'hist'].includes(event.kind) && /Gym/.test(event.rows[0].payee), rows: () => [
    ...['2026-07-22', '2026-08-22', '2026-09-22', '2026-10-24', '2026-11-22'].map(day => row('chequing-a', day, 4500, 'Gym', 'Invented Gym Club')),
    row('chequing-b', '2026-10-20', 45000, 'Groceries', 'Invented Grocer'),
    ...(withStream ? ['2026-07-17', '2026-08-17', '2026-09-17', '2026-10-24', '2026-11-17'] : []).map(day => row('cashback', day, 2000, 'Internet', 'Invented Stream'))] });
  const household = () => {
    const data = H.canonical();
    if (withStream) data.plan.bills.push({ id: 'stream', label: 'Invented Stream', amount: 20, day: 17, payee: 'Invented Stream', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'cashback' });
    return data;
  };
  const step = (day, hour) => [household(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000)];
  const pressed = driver.session(), timed = driver.session();
  timed.saving = false;
  await driver.session().refresh(...step('2026-10-15', 12)); // the first reading of a process may be dropped (see above): not one of these
  count.kept = count.refused = 0;
  let page;
  for (const day of ['2026-10-23', '2026-10-24', '2026-10-29', '2026-10-30']) {
    const { data } = await pressed.refresh(...step(day, 12));
    page = reading(data, driver.advise(data));
    assert.equal(page.kept, null, 'the page stands still on ' + day);
    await timed.refresh(...step(day, 13));
  }
  await timed.timed(...step('2026-10-30', 14), PERIOD);
  const saved = session => session.rows.map(entry => JSON.parse(entry.record).content)
    .find(content => content.kind === 'closing' && content.period.start === PERIOD.start)?.publication.closeStackSurplus?.amount;
  return { ...count, figures: [page.period(PERIOD.start).surplus, saved(pressed), saved(timed)] };
}

(async () => {
  const without = await figures(false), late = await figures(true);
  assert.deepEqual([without.refused, late.refused], [0, 0], 'readings the server refused');
  assert.equal(late.kept, without.kept);
  assert.deepEqual(without.figures, Array(3).fill(without.figures[0]), 'the page and both savers');
  assert.deepEqual(late.figures, without.figures.map(figure => figure - 20), 'the page and both savers with the late bill of 20');
  console.log('a card bill a week late beside bank bills off their day: ' + late.kept + ' readings kept, 0 refused, both saves right');
  process.exit(0);
})().catch(error => { console.error(error.message); process.exit(1); });
