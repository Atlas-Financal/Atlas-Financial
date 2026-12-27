'use strict';
/* Seven withdrawals post on one day and the bank's balance has taken off six of them, although its times say that it holds all seven. The
 * goals must not count the 400 that has left. Invented household, by hand: Savings 3,000 + 500; eighteen withdrawals of 1.00 leave 2,982.
 * The seven are 10 + 20 + 30 + 40 + 50 + 60 + 400 = 610. Trip wants 2,500 first, then Gifts 800.
 *   Sep 29: 2,982 + 500 = 3,482, less 2,500 = 982: Gifts 800, 182 free.
 *   Sep 30, six of seven off: the bank says 2,772 + 500 = 3,272, and 2,872 is there: Gifts 372. Shown before: 772. Now open.
 *   Sep 30, all seven off: 2,372 + 500 = 2,872: Gifts 372.
 * `node test/ledger-simulator/savings-six-of-seven-withdrawals.js` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('../lib/refresh-household/scenario');
require('../../scripts/scoped-card-admission');

async function sixOfSeven() {
  H.OPEN.savings = 3000;
  const driver = require('../lib/refresh-household/driver')(path.join(__dirname, '..', '..'), { identity });
  driver.setMap(H.accountMap);
  await driver.ready;
  const household = () => { const data = H.canonical(); data.plan.commitments[0].amount = 2500; data.plan.commitments[1].amount = 800;
    for (const goal of data.plan.commitments) goal.sinkingFund = true; return data; };
  const DAY = '2026-09-30', LIST = [...Array.from({ length: 18 }, (_, i) => ['2026-09-' + (18 + i % 12), 1]), ...[10, 20, 30, 40, 50, 60, 400].map(amount => [DAY, amount])];
  const rows = missing => rowsFor({ rows: () => LIST.map(([date, amount], i) => ({ acct: 'savings', date, cents: amount * 100, payee: 'Invented withdrawal ' + i,
    plaid: 'invented-bank-id-' + i, from: at(date, 8), nobal: missing && amount === 400 })) });
  const read = async (session, day, list) => {
    const { data } = await session.refresh(household(), H.iso(at(day, 12)), H.snapshot(list, at(day, 12) - 600000));
    const account = data.plan.savingsPoolObservation.accounts.find(row => row.accountId === 'savings');
    const { stackSummary } = driver.advise(data).payPeriodViews.find(view => view.timelineRole === 'current'), savings = stackSummary.savingsAtBalance || stackSummary.savings;
    return { bank: account.value, times: account.holdsPosted === true, saved: ['trip', 'gifts'].map(id => savings.items.find(item => item.id.includes(id)).saved), surplus: stackSummary.surplus.amount };
  };
  // The first reading of a process loads modules on the way and is dropped for it.
  await driver.session().refresh(household(), H.iso(at('2026-09-28', 12)), H.snapshot(rows(false), at('2026-09-28', 11)));
  const surplus = new Set();
  for (const [missing, bank, saved] of [[true, 2772, [2500, null]], [false, 2372, [2500, 372]]]) {
    const session = driver.session(), before = await read(session, '2026-09-29', rows(missing)), after = await read(session, DAY, rows(missing));
    assert.deepEqual([before.bank, before.saved], [2982, [2500, 800]], 'the day before');
    assert.deepEqual([after.bank, after.times, after.saved], [bank, true, saved], missing ? 'six of the seven are off: Gifts is open, never above 372' : 'all seven are off');
    surplus.add(before.surplus).add(after.surplus);
  }
  assert.equal(surplus.size, 1, 'Surplus does not move with Savings');
  driver.close();
}
// In a process of its own: the refresh harness sets the clock and the account map of the process it runs in.
function proveSixOfSevenWithdrawals() {
  const run = require('node:child_process').spawnSync(process.execPath, [__filename], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
}
module.exports = { proveSixOfSevenWithdrawals };
if (require.main === module) sixOfSeven().then(() => { console.log('ok: six of seven withdrawals leave the goal open'); process.exit(0); }, error => { console.error(error); process.exit(1); });
