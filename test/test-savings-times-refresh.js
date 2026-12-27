'use strict';
/* The provider's own times (test-savings-times.js) through the real refresh: on the first reading there is, after a second start the same day,
 * and on every day of a weekend that shows Friday's balance. Not where an earlier balance shows that a
 * withdrawal is missing, on that day or on one of the days before.
 * Invented household: 3,000 + 500 in Savings, goals 2,500 (Nov 20) and 2,000 (Dec 20), so 1,000 for the second; 600 once 400 has left. Open:
 * null. `node test/test-savings-times-refresh.js [part of a name | 1/3 | 2/3 | 3/3]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const household = () => { const data = H.canonical(); data.plan.commitments[0].amount = 2500; data.plan.commitments[1].amount = 2000;
  for (const goal of data.plan.commitments) goal.sinkingFund = true; return data; };
const FRI = '2026-09-25', SAT = '2026-09-26', SUN = '2026-09-27', MON = '2026-09-28', TUE = '2026-09-29';
// [day, days on which the balance lacks it, account, cents, more]; every row carries the bank's own id, as a synced row does.
const rows = (...list) => day => rowsFor({ rows: () => list.map(([date, lacks = [], acct = 'savings', cents = 40000, more], i) => ({ acct, date, cents,
  payee: 'Invented withdrawal ' + i, plaid: 'invented-bank-id-' + i, from: at(date, 8), nobal: lacks.includes(day), ...more })) });
const AS_IT_IS = 'a pending row, not looked at here';
// [name, rows, readings: [day, day of the bank's balance, hour, what comes before it, the bank's last update if it isn't that balance's], second goal, yes]
const CASES = [
  ['the first reading there is', rows([TUE]), [[TUE, TUE, 12]], [600], [true]],
  ['two starts on one day', rows([TUE]), [[TUE, TUE, 12], [TUE, TUE, 18, 'restart']], [600, 600], [true, true]],
  ['read a second before the update', rows([TUE]), [[TUE, TUE, 12, '', 1000]], [null], [false]],
  ['Friday shown until Sunday, first seen on Friday', rows([FRI]), [[FRI, FRI, 12], [SAT, FRI, 12], [SUN, FRI, 12]], [600, 600, 600], [true, true, true]],
  ['a later update on Sunday without a new balance', rows([FRI]), [[FRI, FRI, 12], [SUN, FRI, 12, '', 86400000]], [600, null], [true, false]],
  ['the balance of the day before shows it is missing', rows([TUE, [TUE]]), [[MON, MON, 12], [TUE, TUE, 12]], [1000, null], [true, true]],
  // 600 is backed on Sunday, 200 on Monday; the balance still says 1,000 (issue 2555).
  ['a weekend balance read again without Saturday\'s withdrawal, Friday known', rows([SAT, [SAT, SUN]], [MON, [MON]]), [[FRI, FRI, 12], [SUN, SUN, 12], [MON, MON, 12]], [1000, null, null], [true, true, true]],
  // The bank repeats Friday's amount. What counts is what has come since Friday: since Sunday the new rows cancel out.
  ['the amount of Friday until Monday, eight withdrawals on Saturday', rows(...Array.from({ length: 8 }, () => [SAT, [SAT, SUN, MON], 'savings', 5000]), [MON, [MON], 'savings', 10000], [MON, [MON], 'savings', -10000]),
    [[FRI, FRI, 12], [SAT, SAT, 12], [SUN, SUN, 12], [MON, MON, 12]], [1000, null, null, null], [true, true, true, true]],
  // The posted row names the pending one, as the bank's does. Without that link the server keeps Monday's reading.
  ['pending on Monday, posted on Tuesday under another id, the balance unmoved', rows([MON, [], 'savings', 40000, { pending: true, until: at(TUE, 6) }], [TUE, [TUE], 'savings', 40000, { pplaid: 'invented-bank-id-0' }]),
    [[MON, MON, 12], [TUE, TUE, 12]], [AS_IT_IS, null], [true, true]],
  ['400 on Tuesday after the first reading there is, the balance unmoved', rows([TUE, [TUE], 'savings', 40000, { from: at(TUE, 15) }]), [[TUE, TUE, 12], [TUE, TUE, 18]], [1000, null], [true, true]],
  // 400 pending on Tuesday posts as 450 dated Tuesday, after Wednesday's balance was read.
  ['pending 400 that posts as 450 with the day before as its date', rows([MON, [], 'savings', 40000, { pending: true, until: at(TUE, 6) }], [MON, [TUE], 'savings', 45000, { pplaid: 'invented-bank-id-0', from: at(TUE, 8) }]),
    [[MON, MON, 12], [TUE, TUE, 12]], [AS_IT_IS, null], [true, true]],
  // 50 on Saturday, Monday and Tuesday, all listed by the evening. Each balance is a day older than the list and holds every row up to its own day.
  ['a balance that is always a day older than the rows beside it', rows([SAT, [FRI], 'savings', 5000], [MON, [FRI, SAT], 'savings', 5000], [TUE, [FRI, SAT, MON], 'savings', 5000]),
    [[FRI, FRI, 12], [MON, SAT, 12, 'rows ahead'], [TUE, MON, 12, 'rows ahead'], ['2026-09-30', TUE, 12, 'rows ahead']], [1000, 900, 850, 850], [true, true, true, true]],
  ['Friday shown until Sunday, the other account read nine minutes after the rest', rows([FRI, [], 'savings-dont-touch']), [[FRI, FRI, 12], [SUN, FRI, 12]], [600, 600], [true, true]],
];
async function main() {
  await driver.ready;
  const [part, parts] = /^\d\/\d$/.test(process.argv[2] || '') ? process.argv[2].split('/').map(Number) : [];
  let failed = 0;
  // The first reading of a process loads modules on the way and is dropped for it.
  await driver.session().refresh(household(), H.iso(at(FRI, 9)), H.snapshot(rows([TUE])(FRI), at(FRI, 8)));
  for (const [i, [name, list, readings, want, sure]] of CASES.entries()) {
    if (parts ? i % parts !== part - 1 : process.argv[2] && !name.includes(process.argv[2])) continue;
    const shared = { rows: [], picture: null }, s = driver.session(shared), got = [], yes = [];
    for (const [day, bank, hour, before, later = 0] of readings) {
      if (before === 'restart') s.restart();
      const t = at(day, hour), ahead = before === 'rows ahead', snap = H.snapshot(list(bank), bank === day || ahead ? t - 600000 : at(bank, 20));
      if (ahead) for (const account of snap.accounts) if ([H.ACCT.savings, H.ACCT['savings-dont-touch']].includes(account.id)) account.balance_last_update = new Date(at(bank, 11)).toISOString();
      for (const account of snap.accounts) if (account.plaid_last_successful_update) account.plaid_last_successful_update = new Date(Date.parse(account.balance_last_update) + later).toISOString();
      if (/other account/.test(name)) for (const account of snap.accounts) if (account.id === H.ACCT['savings-dont-touch'])
        for (const key of ['balance_last_update', 'plaid_last_successful_update']) account[key] = new Date(Date.parse(account[key]) + 540000).toISOString();
      const { data } = await s.refresh(household(), H.iso(t), snap);
      const view = driver.advise(data).payPeriodViews.find(v => v.timelineRole === 'current'), summary = view.stackSummary;
      if (want[got.length] === AS_IT_IS) got.push(AS_IT_IS);
      else got.push((summary.savingsAtBalance || summary.savings).items.find(item => /gifts/.test(item.id))?.saved ?? null);
      yes.push(data.plan.savingsPoolObservation.accounts.find(a => a.accountId === (/other account/.test(name) ? 'savings-dont-touch' : 'savings')).holdsPosted === true);
    }
    const right = JSON.stringify([got, yes]) === JSON.stringify([want, sure]) && !shared.rows.some(row => String(row.record).includes('holdsPosted'));
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  ${name}${right ? '' : '  - ' + JSON.stringify([got, yes]) + ' for ' + JSON.stringify([want, sure])}`);
  }
  assert.equal(failed, 0, failed + ' cases failed');
  console.log('ok: the times prove it on every day the same balance is shown');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error.message); process.exit(1); });
