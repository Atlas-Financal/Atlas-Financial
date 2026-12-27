'use strict';
/* A Savings goal never shows money that has left the account while the bank's balance has not taken it off (#2555, #2559), through the real
 * refresh, the drawn page, the assistant and the real save. Invented household: Savings 3,000 + 500. The first goal wants 2,500, the second
 * 2,000, so the second has what is there less 2,500. Pay period September 18 to October 1. By hand, for every reading:
 *   second goal = 3,500 - what has left + what came in - 2,500; `null` (a dash) while the balance cannot be shown to hold a withdrawal;
 *   first goal  = 2,500 while what is there covers it even with everything in doubt gone;
 *   Surplus     = 3,100 pay - 250 bills - 82 minimums = 2,768 finished; less the Budget of 790 = 1,978 while it runs; the next period 95.
 * `node test/test-savings-balance-behind.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const { loadStackPage } = require('./lib/budget-page-harness'), Packet = require('../scripts/assistant-packet');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const [FRI, SAT, SUN, MON, TUE, WED, THU, PAY, SUN2, MON2] = ['09-25', '09-26', '09-27', '09-28', '09-29', '09-30', '10-01', '10-02', '10-04', '10-05'].map(d => '2026-' + d);
const household = () => { const d = H.canonical(); d.plan.commitments[0].amount = 2500; d.plan.commitments[1].amount = 2000; for (const g of d.plan.commitments) g.sinkingFund = true; return d; };
const TO = { cat: 'Transfer', payee: 'AB123 TFR-TO 9999999' }, FROM = { acct: 'savings-dont-touch', cat: 'Transfer', payee: 'AB123 TFR-FR 9999999' };
const GROUP = { plaid: null, raw: { is_group_parent: true, children: [] } }, after = right => [[PAY, right], [MON2, right]];
// [name, rows: [date, cents out, days whose balance lacks it, more], readings: [day, second goal, more]]
const CASES = [
  // #2555
  ['400 out on Saturday, the bank repeats 3,000 on Sunday and Monday', [[SAT, 40000, [SAT, SUN, MON]]], [[FRI, 1000], [SUN, null], [MON, null], [TUE, 600], ...after(600)]],
  ['400 out on the last day, the bank repeats 3,000 over the payday', [[THU, 40000, [THU, PAY, SUN2]]], [[WED, 1000], [THU, null], [PAY, null], [SUN2, null], [MON2, 600]]],
  ['275 out on Saturday, listed only as a group', [[SAT, 27500, [SAT, SUN, MON], GROUP]], [[FRI, 1000], [SUN, null], [MON, null], [TUE, 725], ...after(725)]],
  ['400 out on Friday and in, the bank repeats 2,600', [[FRI, 40000]], [[FRI, 600], [SAT, 600], [SUN, 600], [MON, 600], ...after(600)]],
  // Accepted: nothing earlier to compare with, so the bank's own times stand and 400 too much shows until Monday.
  ['400 out on Saturday, Sunday is the first reading there is', [[SAT, 40000, [SAT, SUN]]], [[SUN, 1000], [MON, 600], ...after(600)]],
  // #2559. 30 + 210 + 400 have left.
  ['seven out on Tuesday, six taken off until Thursday', [...['18', '19', '20'].map(d => ['2026-09-' + d, 1000]), ...[1000, 2000, 3000, 4000, 5000, 6000].map(c => [TUE, c]), [TUE, 40000, [TUE, WED]]],
    [[MON, 970], [TUE, null], [WED, null], [THU, 360], ...after(360)]],
  ['150 more is listed in the evening, dated the day before', [[TUE, 40000], [MON, 15000, [TUE], { from: at(TUE, 15) }]], [[TUE, 600], [TUE, null, { hour: 18 }], [WED, 450], ...after(450)]],
  ['600 between the two Savings accounts, the first read on Monday', [[TUE, 60000, [TUE], TO], [TUE, -60000, [], FROM]], [[MON, 1000], [TUE, null, { own: [MON, 20] }], [WED, 1000], ...after(1000)]],
  ['600 between the two Savings accounts, both read since', [[TUE, 60000, [], TO], [TUE, -60000, [], FROM]], [[MON, 1000], [TUE, 1000], [WED, 1000]]],
  ['400 out and in, 0.80 interest listed a day late', [[TUE, 40000], [TUE, -80, [], { from: at(WED, 8) }]], [[MON, 1000], [TUE, 600.8, { add: 80 }], [WED, 600.8], ...after(600.8)]],
  ['pending 400 that posts as 450 with the day before as its date', [[MON, 40000, [], { pending: true, until: at(TUE, 6) }], [MON, 45000, [TUE], { pplaid: 'invented-bank-id-0', from: at(TUE, 8) }]], [[TUE, null, { from: MON }], [WED, 550]]],
  ['read a part of a millisecond before the update', [[TUE, 40000, [TUE]]], [[TUE, null, { fine: true }], [WED, 600]]],
  // Accepted: earlier balances are written into no saved picture, so after a restart 400 too much shows until Tuesday.
  ['a restart on Monday, 400 of Saturday still missing, 100 of Monday in', [[SAT, 40000, [SAT, SUN, MON]], [MON, 10000]], [[FRI, 1000], [SUN, null], [MON, 900, { restart: true }], [TUE, 500], ...after(500)]],
  // 3,500 - 400 - 700 = 2,400: not even the first goal is covered.
  ['400 of Saturday missing, 700 more out after the balance was read', [[SAT, 40000, [SAT, SUN, MON, TUE]], [TUE, 70000, [TUE]]], [[FRI, 1000], [TUE, null, { own: [MON, 20], first: null }], [WED, 0, { first: 2400 }]]],
  // Money that came in never makes a goal read lower than the bank does.
  ['400 in on Saturday and in the balance', [[SAT, -40000]], [[FRI, 1000], [SAT, 1400], [SUN, 1400], [MON, 1400], ...after(1400)]],
  ['400 in on Saturday that the bank shows from Tuesday', [[SAT, -40000, [SAT, SUN, MON]]], [[FRI, 1000], [SUN, 1000], [MON, 1000], [TUE, 1400], ...after(1400)]],
  ['400 in on Saturday, listed only from Monday', [[SAT, -40000, [], { from: at(MON, 8) }]], [[FRI, 1000], [SUN, 1400, { add: 40000 }], [MON, 1400], [TUE, 1400]]],
  // Allowed: the balance rose while 150 left, and no row says why yet. 1,250 is there.
  ['400 in on Saturday, listed only from Monday, 150 out at once', [[SAT, -40000, [], { from: at(MON, 8) }], [SAT, 15000]], [[FRI, 1000], [SUN, null, { add: 40000 }], [MON, 1250], [TUE, 1250]]],
  ['400 in and 150 out on Saturday, both in the balance', [[SAT, -40000], [SAT, 15000]], [[FRI, 1000], [SUN, 1250], [MON, 1250], ...after(1250)]],
  // The balance shows less than there is: 850 now, 1,250 once the deposit is in.
  ['400 in on Saturday that the bank shows from Tuesday, 150 out at once', [[SAT, -40000, [SAT, SUN, MON]], [SAT, 15000]], [[FRI, 1000], [SUN, 850], [MON, 850], [TUE, 1250]]],
  // The bank says 3,499.50: the 2.00 is missing and 0.50 went out without a row. 997.50 is there, not 999.50.
  ['2 out on Tuesday and missing, 0.50 gone without a row', [[TUE, 200, [TUE]]], [[MON, 1000], [TUE, null, { add: -50 }]]],
  // Equal amounts, one of them late.
  ['two of 200 on Saturday, one in', [[SAT, 20000], [SAT, 20000, [SAT, SUN, MON]]], [[FRI, 1000], [SUN, null], [MON, null], [TUE, 600]]],
  ['200 out on Saturday and 200 back on Monday, both in', [[SAT, 20000], [MON, -20000]], [[FRI, 1000], [SUN, 800], [MON, 1000], [TUE, 1000]]],
];
// The save asks for committed code (private-period-history.js): with uncommitted changes it saves nothing, so only then are its checks left out.
const COMMITTED = !require('node:child_process').execFileSync('git', ['status', '--porcelain', '--', 'public', 'scripts'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim();
async function play([name, list, reads]) {
  const rows = day => rowsFor({ rows: () => list.map(([date, cents, lacks = [], more], i) => ({ acct: 'savings', date, cents, cat: 'Misc', payee: 'Invented payment ' + i, plaid: 'invented-bank-id-' + i,
    from: at(date, 8), nobal: lacks.includes(day), ...more })) });
  const shared = { rows: [], picture: null }, session = driver.session(shared);
  const read = async (day, o = {}) => {
    const t = at(day, o.hour || 12), snap = H.snapshot(rows(day), t - 600000);
    // The bank's own times say that each balance holds every row of its read.
    for (const a of snap.accounts) {
      const mine = a.id === H.ACCT.savings;
      if (mine && o.own) a.balance_last_update = a.last_fetch = H.iso(at(...o.own));
      if (mine && o.add) a.balance = (Number(a.balance) + o.add / 100).toFixed(2);
      a.plaid_last_successful_update = o.fine ? a.balance_last_update.replace(/\.\d+Z/, '.123999Z') : a.balance_last_update;
      if (o.fine) a.balance_last_update = a.balance_last_update.replace(/\.\d+Z/, '.123001Z');
    }
    return (await session.refresh(household(), H.iso(t), snap)).data;
  };
  for (const [day, right, o = {}] of reads) {
    if (o.from) await read(o.from);
    if (o.restart) session.restart();
    const data = await read(day, o), page = await loadStackPage({ data }), at_ = `${name}, ${day}${o.hour ? ' evening' : ''}: `;
    const now = page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current').stackSummary, savings = now.savingsAtBalance || now.savings;
    const funded = part => { const row = savings.items.find(i => i.id.includes(part)), sheet = savings.details.find(i => i.key.includes(part))?.itemFunding?.funded; return [row.saved, sheet ? sheet.amount : row.saved]; };
    assert.deepEqual(funded('gifts'), [right, right], at_ + 'the second goal, on its row and its sheet');
    const first = o.first === undefined ? 2500 : o.first;
    assert.deepEqual(funded('trip'), [first, first], at_ + 'the first goal');
    assert.equal(now.surplus.amount, day < PAY ? 1978 : 95, at_ + 'Surplus');
    const said = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems.items.find(i => /gifts/.test(i.id)).fundedAmount;
    assert.equal(said, right, at_ + 'the assistant');
    if (day < PAY) continue;
    page.selectPeriod('2026-09-18');
    assert.equal((page.blockHtml('timeline').match(/data-stack-period="2026-09-18"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</) || [])[1], '+$2,768', at_ + 'the finished period');
    if (!COMMITTED) continue;
    const saved = shared.rows.map(row => typeof row.record === 'string' ? row.record : JSON.stringify(row.record)), closes = saved.map(text => JSON.parse(text).content).filter(content => content.kind === 'closing');
    assert.equal(closes.length, 1, at_ + 'saved once');
    assert.equal(closes[0].publication.closeStackSurplus?.amount, 2768, at_ + 'the saved Surplus');
    assert.ok(!saved.some(text => /holdsPosted|"earlier"|"morning"|commitment:gifts/.test(text)), at_ + 'nothing of the goals or of earlier balances is saved');
  }
}
(async () => {
  await driver.ready;
  // The first reading of a process loads modules on the way and is dropped for it.
  await driver.session().refresh(household(), H.iso(at(FRI, 9)), H.snapshot(rowsFor({ rows: () => [] }), at(FRI, 8)));
  let failed = 0;
  for (const entry of CASES) if (entry[0].includes(process.argv[2] || '')) {
    try { await play(entry); console.log('ok   ' + entry[0]); } catch (error) { failed++; console.log('FAIL ' + (error.code === 'ERR_ASSERTION' ? error.message.split('\n')[0] + ' | shown ' + JSON.stringify(error.actual) + ', right ' + JSON.stringify(error.expected) : error.stack)); }
  }
  driver.close();
  console.log(failed ? failed + ' failed' : 'all ' + CASES.length + ' as worked by hand');
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(2); });
