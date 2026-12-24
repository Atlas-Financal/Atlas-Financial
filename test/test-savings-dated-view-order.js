'use strict';
/* One bank reading, one answer: a withdrawal from Savings on Friday, proved in or out of Friday's balance (test-savings-day-order.js), stays
 * proved while the page shows Friday's bank data on Saturday and Sunday. Through the real refresh. Invented household: 3,000 + 500 in
 * Savings, goals 2,500 (Nov 20) and 2,000 (Dec 20). 400 leaves on Friday: 3,100 for the goals = 2,500 + 600. Not proved: 600 or 200, so null.
 * What is kept or saved, bank backing and permission stay as they are without the earlier balance.
 * `node test/test-savings-dated-view-order.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const household = () => { const data = H.canonical(); data.plan.commitments[0].amount = 2500; data.plan.commitments[1].amount = 2000;
  for (const goal of data.plan.commitments) goal.sinkingFund = true; return data; };
const THU = '2026-09-24', FRI = '2026-09-25', SAT = '2026-09-26', SUN = '2026-09-27', MON = '2026-09-28';
const rows = more => rowsFor({ rows: () => [{ acct: 'savings', date: FRI, cents: 40000, payee: 'Invented withdrawal', from: at(FRI, 8), ...more }] });
const several = (...list) => day => rowsFor({ rows: () => list.map(([date, lacks = []], i) => ({ acct: 'savings', date, cents: 40000, payee: 'Invented withdrawal ' + i, from: at(date, 8), nobal: lacks.includes(day) })) });
// [name, rows, readings: [day, day of the bank's data, what comes before it], second goal at each reading]
const CASES = [
  ['in the balance on Friday', rows(), [[THU, THU], [FRI, FRI], [SAT, FRI], [SUN, FRI], [MON, MON]], [1000, 600, 600, 600, 600]],
  ['not in the balance yet', rows({ nobal: true }), [[THU, THU], [FRI, FRI], [SAT, FRI], [SUN, FRI]], [1000, 600, 600, 600]],
  ['first seen on Saturday, after a restart', rows(), [[THU, THU], [SAT, FRI, 'restart'], [SUN, FRI]], [1000, 600, 600]],
  // What is open on Friday stays open over the weekend.
  ['Friday\'s balance holds only Thursday\'s withdrawal', several([THU, [THU]], [FRI, [FRI]]), [[THU, THU], [FRI, FRI], [SAT, FRI], [SUN, FRI]], [null, null, null, null]],
  ['one from Wednesday, in every balance or in none', several(['2026-09-23'], [FRI]), [[THU, THU], [FRI, FRI], [SAT, FRI], [SUN, FRI]], [600, null, null, null]],
  ['nothing earlier', rows(), [[FRI, FRI], [SAT, FRI]], [null, null]],
];
const gifts = data => { const view = driver.advise(data).payPeriodViews.find(v => v.timelineRole === 'current'), summary = view.stackSummary;
  return (summary.savingsAtBalance || summary.savings).items.find(item => /gifts/.test(item.id))?.saved ?? null; };
const bare = data => { const copy = structuredClone(data); for (const account of copy.plan.savingsPoolObservation.accounts) delete account.earlier; return copy; };
const release = data => { const r = driver.advise(data), b = r.savingsFunding.backing; return [b.status, b.reason, b.funding, r.payPeriodViews.find(v => v.timelineRole === 'current').stackSummary.surplus]; };
async function main() {
  await driver.ready;
  let failed = 0;
  // The first reading of a process loads modules on the way and is dropped for it.
  await driver.session().refresh(household(), H.iso(at(THU, 9)), H.snapshot(rows(), at(THU, 8)));
  for (const [name, list, readings, want] of CASES) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    const shared = { rows: [], picture: null }, s = driver.session(shared), got = [], wrong = [];
    for (const [day, bank, before] of readings) {
      if (before === 'restart') s.restart();
      const t = at(day, 12), { data } = await s.refresh(household(), H.iso(t), H.snapshot(typeof list === 'function' ? list(bank) : list, bank === day ? t - 600000 : at(bank, 20)));
      got.push(gifts(data));
      if (bank !== day && data.meta.asOf !== bank) wrong.push(day + ' is not shown as of ' + bank);
      if (JSON.stringify(release(data)) !== JSON.stringify(release(bare(data)))) wrong.push(day + ': the earlier balance changed backing or Surplus');
    }
    if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`second goal ${JSON.stringify(got)} for ${JSON.stringify(want)}`);
    if (JSON.stringify([shared.picture, shared.rows]).includes('earlier\\"')) wrong.push('the earlier balance is saved');
    if (wrong.length) failed++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.length ? '  - ' + wrong.join('; ') : ''}`);
  }
  // Only the same, known household's record helps.
  if (!process.argv[2] || 'the household'.includes(process.argv[2])) {
    const shared = { rows: [], picture: null };
    await driver.session(shared).refresh(household(), H.iso(at(THU, 12)), H.snapshot(rows(), at(THU, 12) - 600000));
    const saved = JSON.parse(shared.picture.record).picture, friday = structuredClone(saved.data);
    for (const account of friday.plan.savingsPoolObservation.accounts) account.evidenceDate = FRI;
    const earlier = (own, asked) => { const mem = driver.Memory.create(); mem.restoreClear({ ...saved, householdAccountId: own }); mem.clear();
      return mem.withEarlierSavings(saved.context, asked, friday).plan.savingsPoolObservation.accounts[0].earlier?.[0].date || null; };
    const id = saved.householdAccountId, got = [earlier(id, id), earlier(id, 'invented-other'), earlier(null, null)], right = JSON.stringify(got) === JSON.stringify([THU, null, null]);
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  the household${right ? '' : '  - ' + JSON.stringify(got)}`);
  }
  assert.equal(failed, 0, failed + ' cases failed');
  console.log('ok: one bank reading gives one answer on every day it is shown');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error.message); process.exit(1); });
