'use strict';
/* #2719, OD-055. A card minimum nobody paid rolls on, beside a bill of a closed day and a linked bill paid days late, through the real refresh and
 * both savers. The server works every reading out again from its own copy and refuses it when the two differ by anything, the order of a list too:
 * then no figure moves any more. So every reading here is counted, and none may be refused.
 * Invented household (test/lib/refresh-household), by hand:
 *   Oct 16 to 29: pay 2,400 + 700 - gym 45 - groceries 820 - minimums 70 = 2,165. Triangle's 12, due Oct 20, is not paid: it rolls on.
 *   Oct 30 to Nov 12: pay 2,400 - hydro 110 (due Sunday Nov 1, posted Monday) - insurance 95 (linked, due Nov 1, paid Nov 5) - mortgage 1,300
 *     - Budget 790 - minimums 60 = 45. While it runs the 12 is held: 33. Finished with 450 of the 790 spent: 45 + 340 = 385, the 12 rolls on.
 *   Nov 13 to 26: pay 2,400 + 700 - bills 200 - Budget 790 - minimums 82 = 2,028, less the 12: 2,016.
 * `node test/test-rolled-minimum-beside-late-bills.js` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const rule = id => identity.rules.find(row => row.eventId === id);
rule('hydro').postingDateRule = 'same-day-or-weekend-next-business-day';
delete rule('insurance').lunchMoneyItemNames;
Object.assign(rule('insurance'), { lunchMoneyRecurringIds: ['7001'], requiredPostingEvidence: 'posted' });
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

// Every fresh reading that qualifies: did the server keep it (it holds the replay evidence) or refuse it?
const count = { kept: 0, refused: 0 }, apply = driver.Live.applyForServer;
driver.Live.applyForServer = (canonical, env, options) => apply(canonical, env, options?.onObservation && !options.evidence
  ? { ...options, onObservation(check) { if (check.qualified) count[check.evidence ? 'kept' : 'refused']++; options.onObservation(check); } } : options);

const OCTOBER = { start: '2026-10-16', end: '2026-10-29' }, NOVEMBER = { start: '2026-10-30', end: '2026-11-12' }, SUNDAY = '2026-11-01';
const bank = (acct, date, cents, cat, payee, more) => ({ acct, date, cents, cat, payee, from: at(date, 8), ...more });
const card = (id, date, cents, payee) => [bank('chequing-a', date, cents, 'Transfer', payee, { notes: 'card payment: ' + H.CARDNAME[id] }), bank(id, date, -cents, 'Transfer', 'PAYMENT - THANK YOU')];
const household = () => { const data = H.canonical(); data.plan.cardPurchaseCoverage.payDownOnly = ['tdcc', 'triangle', 'mbna']; return data; };
const DROP = e => (e.kind === 'bill' && ['hydro', 'insurance'].includes(e.econ.id) && e.econ.due === H.day(SUNDAY))
  || (e.kind === 'cardpay' && (e.econ.due >= H.day(NOVEMBER.start) || e.econ.card === 'triangle' && e.econ.due >= H.day(OCTOBER.start)));
const world = rowsFor({ drop: DROP, rows: () => [
  bank('chequing-b', '2026-10-20', 82000, 'Groceries', 'Invented Grocer'), bank('chequing-b', '2026-11-04', 45000, 'Groceries', 'Invented Grocer'),
  bank('chequing-a', '2026-11-02', 11000, 'Utilities', 'Invented Hydro Co'), bank('chequing-a', '2026-11-05', 9500, 'Insurance', 'Invented Insurance Ltd', { raw: { recurring_id: 7001 } }),
  ...card('travelvisa', '2026-11-08', 2500, 'TV123 TFR-TO C/C'), ...card('cashback', '2026-11-10', 2000, 'CB123 TFR-TO C/C'), ...card('tdcc', '2026-11-12', 1500, 'TD123 TFR-TO C/C')] });

(async () => {
  const [pressed, timed] = [driver.session(), driver.session()], step = (day, hour) => [household(), H.iso(at(day, hour)), H.snapshot(world, at(day, hour) - 600000)];
  timed.saving = false;
  await driver.session().refresh(...step('2026-10-28', 12)); // the first reading of a process may be dropped (see above): not one of these
  count.kept = count.refused = 0;
  const held = { '2026-10-29': 2153, '2026-10-30': 33, '2026-11-02': 33, '2026-11-03': 33, '2026-11-05': 33, '2026-11-12': 33, '2026-11-13': 2016, '2026-11-16': 2016, '2026-11-17': 2016 };
  let readings = 0;
  for (const [day, running] of Object.entries(held)) {
    if (day > OCTOBER.end) {
      await timed.refresh(...step(day, 7)); readings++;
      if (day !== NOVEMBER.end) await timed.timed(...step(day, 8), day < NOVEMBER.end ? OCTOBER : NOVEMBER);
    }
    const { data } = await pressed.refresh(...step(day, 12)), page = reading(data, driver.advise(data)); readings++;
    assert.deepEqual([page.surplus, page.blank, page.kept], [running, null, null], 'the page on ' + day);
  }
  const closes = [pressed, timed].map(session => session.rows.map(row => JSON.parse(row.record).content)
    .filter(content => content.kind === 'closing' && content.period.start >= OCTOBER.start).map(content => [content.period.start, content.publication.closeStackSurplus?.amount]));
  assert.deepEqual(closes, [pressed, timed].map(() => [[OCTOBER.start, 2165], [NOVEMBER.start, 385]]), 'both savers');
  assert.equal(count.refused, 0, 'the server refused ' + count.refused + ' of its readings');
  assert.ok(count.kept >= readings, count.kept + ' kept of at least ' + readings);
  console.log('a rolled minimum beside a closed-day bill and a linked bill paid late: ' + count.kept + ' readings kept, 0 refused');
  process.exit(0);
})().catch(error => { console.error(error.message); process.exit(1); });
