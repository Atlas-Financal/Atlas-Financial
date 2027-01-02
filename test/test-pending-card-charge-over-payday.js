'use strict';
/* A card charge that no Budget row counts (the ledger files it as a transfer, or it is interest) and that is still pending when its pay period ends
 * (#2919). The period that has ended and is not saved yet counts it once, as the running period did and as the save does. Played through the real
 * refresh and the real timed save in an invented household. By hand: pay 1,000, groceries 200 (planned 200): 800 with nothing else, in both periods.
 *   charge of 50 on December 31:                  750 running, 750 ended, 750 saved
 *   it posts as 60:                               750 until then, then 740, saved 740
 *   the bank dates it January 2:                  December 800, January 750
 *   it disappears:                                750 while it is listed, then 800
 *   it is repaid on January 1:                    December keeps the 50, the payment takes nothing from January
 *   a pending return of 20 on 80 of groceries:    720 until it posts, then 740 (as before this change)
 * `node test/test-pending-card-charge-over-payday.js` */
process.env.REFRESH_HOUSEHOLD_START = '2026-12-04';
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const H = require('./lib/refresh-household/house');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity: structuredClone(H.identity) });
driver.setMap(structuredClone(H.accountMap));
const D31 = '2026-12-31', J = day => '2027-01-0' + day, at = (day, hour) => Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000;
const BEFORE = { start: '2026-12-04', end: '2026-12-17' }, OLD = { start: '2026-12-18', end: D31 }, NEW = J(1);
const canonical = () => {
  const data = H.canonical(), plan = data.plan;
  plan.income = [{ ...plan.income[0], amount: 1000 }]; plan.bills = []; plan.commitments = []; plan.obligations = []; plan.savingsEarmarks.pools[0].goalRefs = [];
  plan.budget.categories = [{ ...plan.budget.categories[0], plannedPayday: 200 }];
  return data;
};
let id = 960000;
const row = (acct, date, cents, more = {}) => ({ id: ++id, acct, date, cents, from: at(date, 7), cat: 'Groceries', payee: 'Invented Grocer', ...more });
const CHARGE = { cents: 5000, cat: 'Transfer' }, REPAID = row('chequing-a', J(1), 5000, { cat: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' });
// posts: what the bank lists from January 2 on, null where the row is gone. ended / running: [January 1, January 3].
const CASES = {
  'posts as it was': { posts: {}, ended: [750, 750], running: [800, 800], saved: 750 },
  'interest': { charge: { cents: 5000, cat: null, payee: 'INTEREST CHARGES' }, posts: {}, ended: [750, 750], running: [800, 800], saved: 750 },
  'posts with another amount': { posts: { cents: 6000 }, ended: [750, 740], running: [800, 800], saved: 740 },
  'posts in the next period': { posts: { date: J(2) }, ended: [750, 800], running: [800, 750], saved: 800 },
  'disappears': { posts: null, ended: [750, 800], running: [800, 800] },
  'repaid after payday': { more: [REPAID], posts: {}, ended: [750, 750], running: [800, 800], saved: 750 },
  'a pending return': { more: [row('travelvisa', '2026-12-28', 8000)], charge: { cents: -2000 }, posts: {}, first: 720, ended: [720, 740], running: [800, 800], saved: 740 },
};
const step = (rows, day, hour) => [canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000)];
before(async () => { await driver.ready; await driver.session().refresh(...step([], BEFORE.end, 12), 'ok', false); }); // a process's first refresh has no bank reading
after(() => driver.close());

for (const [name, { charge = CHARGE, more = [], posts, first = 750, ended, running, saved }] of Object.entries(CASES)) test(name, async () => {
  const known = at(J(2), 9), hold = row('travelvisa', D31, charge.cents, { ...charge, pending: true, plaid: 'hold', until: known });
  const rows = [...[BEFORE.start, OLD.start, NEW].flatMap(day => [row('chequing-a', day, -100000, { cat: 'Payroll', payee: 'Invented Employer' }), row('chequing-b', day, 20000)]), ...more, hold,
    ...(posts ? [{ ...hold, id: ++id, pending: false, plaid: 'posted', pplaid: 'hold', from: known, until: undefined, ...posts }] : [])];
  const server = driver.session(), surplus = async (day, start) => {
    const { data } = await server.refresh(...step(rows, day, 12), 'ok', false), views = driver.advise(data).payPeriodViews;
    return start.map(one => views.find(view => view.start === one).stackSummary.surplus.amount);
  };
  const closes = () => server.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === OLD.start).map(item => item.publication.closeStackSurplus.amount);
  await server.refresh(...step(rows, BEFORE.end, 12), 'ok', false);
  await server.timed(...step(rows, OLD.start, 0.2), BEFORE);
  assert.deepEqual(await surplus(D31, [OLD.start]), [first], 'December 31, running');
  for (const [i, day] of [J(1), J(3)].entries()) {
    await server.timed(...step(rows, day, 11.5), OLD);
    assert.deepEqual(await surplus(day, [OLD.start, NEW]), [ended[i], running[i]], day);
    assert.deepEqual(closes(), i && saved ? [saved] : [], day + ', saved');
  }
});
