'use strict';
/* The earlier Savings balance that proves a same-day withdrawal in or out (test-savings-day-order.js), through the real refresh: kept by the
 * running server, brought back by the saved picture after a restart, still there after a weekend without a new balance, and
 * written into no saved picture and no saved period. Invented household: 3,000 + 500 in Savings, goals 2,500 (Nov 20) and 2,000 (Dec 20).
 * 400 withdrawn: 3,100 left for the goals = 2,500 + 600, whether the bank says 3,100 (it is in) or still 3,500 (it is not).
 * Not proved: 3,100 or 2,700 (3,500 or 3,100), so the second goal is 600 or 200 (1,000 or 600): blank.
 * `node test/test-savings-day-order-refresh.js [part of a name | 1/5 ... 5/5]` (SHOW=1 prints what each reading and each saved picture held) */
const assert = require('node:assert/strict'), path = require('node:path'), SHOW = process.env.SHOW;
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const household = () => { const data = H.canonical(); data.plan.commitments[0].amount = 2500; data.plan.commitments[1].amount = 2000;
  for (const goal of data.plan.commitments) goal.sinkingFund = true; return data; };
const rows = (day, more) => rowsFor({ rows: () => [{ acct: 'savings', date: day, cents: 40000, payee: 'Invented withdrawal', from: at(day, 8), ...more }] });
const NOT_IN = { nobal: true };
// Several rows as the feed has them on one day: [day, cents, days on which the balance lacks it, first day in the feed].
const several = (...list) => day => rowsFor({ rows: () => list.map(([date, cents, lacks = [], seen = date], i) => ({ acct: 'savings', date, cents, payee: 'Invented movement ' + i, from: at(seen, 8), nobal: lacks.includes(day) })) });
const SAT = '2026-09-26', SUN = '2026-09-27', MON = '2026-09-28', FRI = '2026-09-25', OCT_SAT = '2026-10-03', OCT_SUN = '2026-10-04', OCT_MON = '2026-10-05';
// Clean pre-movement reserve reading, with distinct native IDs for each of seven posted withdrawals.
const partialRows = lacks => day => rowsFor({
  drop: event => event.rows.some(row => /^savings/.test(row.acct || '')),
  rows: () => [10,20,30,40,50,60,400].map(amount => ({
    acct: 'savings', date: SAT, cents: amount * 100, cat: 'Misc',
    payee: 'Invented movement ' + amount, plaid: 'partial-' + amount, from: at(SAT,8),
    nobal: amount === 400 && lacks.includes(day),
  })),
});
const OLD_ROW = several(['2026-09-24', 40000, ['2026-09-30', '2026-10-02', OCT_SAT, OCT_SUN]], [OCT_MON, 40000, [OCT_MON]]);
// [name, rows, readings: [day, hour, what comes before it, day of the bank's data], second goal at each reading]
const CASES = [
  ['in the balance', rows('2026-09-29'), [['2026-09-28', 12], ['2026-09-29', 12], ['2026-09-29', 18]], [1000, 600, 600]],
  // #2559 case 1: 3000 + 500, seven debits sum to 610; the reported balance
  // moves by 210 only. The second goal is backed by 390, not 790.
  ['partial balance movement persists on a later day',
    partialRows([SAT,SUN]),
    [[FRI,12],[SAT,12],[SUN,12],[MON,12]], [1000,null,null,390], [2500,2500,2500,2500]],
  ['partial balance control: every debit already reflected',
    partialRows([]),
    [[FRI,12],[SAT,12],[SUN,12],[MON,12]], [1000,390,390,390], [2500,2500,2500,2500]],

  ['not in the balance yet', rows('2026-09-29', NOT_IN), [['2026-09-28', 12], ['2026-09-29', 12]], [1000, 600]],
  // A weekend's balance can lack what the feed already shows: Monday's balance may then hold Saturday's row and not Monday's.
  ['400 on Saturday that Sunday lacks, 400 on Monday that Monday lacks', several([SAT, 40000, [SAT, SUN]], [MON, 40000, [MON]]), [[SUN, 12], [MON, 12]], [1000, null]],
  ['a deposit on Saturday that Sunday lacks, 400 on Monday', several([SAT, -40000, [SAT, SUN]], [MON, 40000]), [[SUN, 12], [MON, 12]], [1000, null]],
  ['the amount of Friday until Monday, 400 on Saturday and on Monday', several([SAT, 40000, [SAT, SUN, MON]], [MON, 40000, [MON]]), [[FRI, 12], [SAT, 12], [SUN, 12], [MON, 12]], [1000, 600, 1000, null]],
  ['an amount that repeats from Friday to Sunday, a row from nine days before Sunday', several(['2026-09-18', 40000], [MON, 40000]), [[FRI, 12], [SUN, 12], [MON, 12]], [600, 600, null]],
  // The bank repeats 3,000 from Wednesday to Sunday without September's 400. No restart may forget that the amount can be an old one.
  ...[['without a restart'], ['a restart on Saturday', OCT_SAT], ['a restart on Sunday', OCT_SUN], ['a restart on Monday', OCT_MON], ['restarts on Saturday and Monday', OCT_SAT, OCT_MON]].map(([name, ...restarts]) =>
    ['400 from eleven days before that no balance holds until Monday, ' + name, OLD_ROW,
      ['2026-09-30', '2026-10-02', OCT_SAT, OCT_SUN, OCT_MON].map(day => [day, 12, restarts.includes(day) ? 'restart' : '']), [1000, 1000, 1000, 1000, null]]),
  ['the same, and the first reading there is on Sunday', OLD_ROW, [[OCT_SUN, 12], [OCT_MON, 12]], [1000, null]],
  ['a weekday withdrawal, nothing else for twelve days, a restart the evening before', rows('2026-09-29'), [[MON, 12], [MON, 20, 'restart'], ['2026-09-29', 12]], [1000, 1000, 600]],
  // Of an amount that repeats, only the rows known at its first reading can be inside it.
  ['a row of September 28 that the feed shows only from October 10, while the bank repeats 3,000',
    several(['2026-09-28', 40000, ['2026-10-10', '2026-10-11'], '2026-10-10'], ['2026-10-12', 40000, ['2026-10-12']]),
    ['07', '08', '09', '10', '11', '12'].map(day => ['2026-10-' + day, 12]), [1000, 1000, 1000, 1000, 1000, null]],
  ['300 on Saturday, proved by Friday and Sunday, 400 on Monday', several([SAT, 30000], [MON, 40000]), [[FRI, 12], [SUN, 12], [MON, 12]], [1000, 700, 300]],
  ['a restart between the two balances', rows('2026-09-29'), [['2026-09-28', 12], ['2026-09-29', 12, 'restart']], [1000, 600]],
  // The saved picture is then the one of the same day, and its format stays as it is.
  ['a second restart on the same day', rows('2026-09-29'), [['2026-09-28', 12], ['2026-09-29', 12, 'restart'], ['2026-09-29', 18, 'restart']], [1000, 600, null]],
  // With saving off a start reads and keeps no picture; the next start finds the one of the day before again.
  ['a start with saving off, then one with saving on', rows('2026-09-29'), [['2026-09-28', 12], ['2026-09-29', 12, 'off'], ['2026-09-29', 18, 'restart']], [1000, null, 600]],
  ['a saved picture that does not say its rows are complete', rows('2026-09-29'), [['2026-09-28', 12], ['2026-09-29', 12, 'cut']], [1000, null]],
  ['the first reading there is', rows('2026-09-29'), [['2026-09-29', 12]], [null]],
  ['the next bank day', rows('2026-09-29'), [['2026-09-29', 12], ['2026-09-30', 12]], [null, 600]],
  ['a Monday after a weekend without a new balance', rows('2026-09-28'),
    [['2026-09-25', 12], ['2026-09-26', 12, '', '2026-09-25'], ['2026-09-27', 12, '', '2026-09-25'], ['2026-09-28', 12]], [1000, 1000, 1000, 600]],
  ['the same Monday after a restart on Sunday', rows('2026-09-28'),
    [['2026-09-25', 12], ['2026-09-27', 12, '', '2026-09-25'], ['2026-09-28', 12, 'restart']], [1000, 1000, 600]],
];
async function main() {
  await driver.ready;
  let failed = 0;
  // The first reading of a process loads modules on the way and is dropped for it: not what is measured here.
  await driver.session().refresh(household(), H.iso(at('2026-09-28', 12)), H.snapshot(rows('2026-09-29'), at('2026-09-28', 11)));
  const [part, parts] = /^\d\/\d$/.test(process.argv[2] || '') ? process.argv[2].split('/').map(Number) : [];
  const mine = (name, i) => parts ? i % parts === part - 1 : !process.argv[2] || name.includes(process.argv[2]);
  for (const [i, [name, list, readings, want, wantFirst]] of CASES.entries()) {
    if (!mine(name, i)) continue;
    const shared = { rows: [], picture: null }, s = driver.session(shared), got = [], first = [], notes = [];
    for (const [day, hour, step, bank = day] of readings) {
      const t = at(day, hour), before = step === 'cut' ? 'restart' : step, held = shared.picture;
      if (step === 'cut') { const saved = JSON.parse(held.record); delete saved.picture.data.liveOverlay.currentPeriodActuals.savingsFetchCoverage; shared.picture = { ...held, record: JSON.stringify(saved) }; }
      if (step === 'off') { shared.picture = null; s.saving = false; s.restart(); }
      const snap = H.snapshot(typeof list === 'function' ? list(bank) : list, bank === day ? t - 600000 : at(bank, 20));
      if (before === 'restart') {
        // Measured: what the saved picture hands back is the earlier balance with its own day and account.
        const kept = JSON.parse(shared.picture.record).picture.data.plan.savingsPoolObservation.accounts.map(a => [a.accountId, a.value, a.evidenceDate]);
        notes.push('kept ' + JSON.stringify(kept));
        s.restart();
      }
      const { data } = await s.refresh(household(), H.iso(t), snap);
      if (step === 'off') { shared.picture = held; s.saving = true; }
      const view = driver.advise(data).payPeriodViews.find(v => v.timelineRole === 'current'), summary = view.stackSummary, savings = summary.savingsAtBalance || summary.savings;
      got.push(savings.items.find(item => /gifts/.test(item.id))?.saved ?? null);
      first.push(savings.items.find(item => /trip/.test(item.id))?.saved ?? null);
      notes.push([day, ...data.plan.savingsPoolObservation.accounts.filter(a => a.accountId === 'savings').map(a => a.evidenceDate + ' ' + a.value + ' / ' + ([].concat(a.earlier || []).map(e => e.date + ' ' + e.value + ' since ' + e.since).join(', ') || 'nothing earlier'))].join(': '));
    }
    const wrong = [];
    try { assert.deepEqual(got, want); } catch (_) { wrong.push(`second goal ${JSON.stringify(got)} for ${JSON.stringify(want)}`); }
    if (wantFirst) try { assert.deepEqual(first, wantFirst); } catch (_) { wrong.push(`first goal ${JSON.stringify(first)} for ${JSON.stringify(wantFirst)}`); }
    if (shared.picture.record.includes('"earlier"')) wrong.push('the saved picture carries the earlier balance');
    if (shared.rows.some(row => String(row.record).includes('"earlier"'))) wrong.push('a saved period carries it');
    if (wrong.length) failed++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.length ? '  - ' + wrong.join('; ') : ''}${wrong.length || SHOW ? '\n        ' + notes.join('\n        ') : ''}`);
  }
  // The earlier balance belongs to one household: after the pictures are dropped, another household's reading gets none.
  if (mine('another household', CASES.length)) {
    const shared = { rows: [], picture: null }, s = driver.session(shared), t = at('2026-09-28', 12);
    await s.refresh(household(), H.iso(t), H.snapshot(rows('2026-09-29'), t - 600000));
    const read = { startDate: '2026-09-01', endDate: '2026-09-29', complete: true, hasMore: false, truncated: false };
    const first = JSON.parse(shared.picture.record).picture, checkedAt = '2026-09-29T19:00:00.000Z';
    const earlier = (who, whole = true) => {
      const mem = driver.Memory.create(), next = structuredClone(first);
      Object.assign(next, { householdAccountId: who, lastBudgetAccountId: who, checkedAt });
      for (const account of next.data.plan.savingsPoolObservation.accounts) account.evidenceDate = '2026-09-29';
      if (!whole) next.data.liveOverlay.currentPeriodActuals.savingsFetchCoverage.complete = false;
      mem.restoreClear(first); mem.clear();
      mem.publish('k', { schema: driver.Memory.SCHEMA, payload: { provider: 'lunchmoney', fetchedAt: checkedAt, accounts: [], categories: [], tags: [], transactions: [],
        transactionWindow: read, pendingCoverage: { ...read, basis: 'is_pending-unbounded' } } }, next);
      return mem.withLastKnownSavingsDisplay(next.context, who, checkedAt, next.data).plan.savingsPoolObservation.accounts.map(a => [].concat(a.earlier || [])[0]?.date || null);
    };
    // Since when an amount stands: known only after another amount was seen here.
    const mem = driver.Memory.create(), next = structuredClone(first), later = '2026-10-02T19:00:00.000Z';
    next.checkedAt = later;
    for (const account of next.data.plan.savingsPoolObservation.accounts) Object.assign(account, { evidenceDate: '2026-10-02', value: account.value - 300 });
    mem.restoreClear(first);
    mem.publish('k', { schema: driver.Memory.SCHEMA, payload: { provider: 'lunchmoney', fetchedAt: later, accounts: [], categories: [], tags: [], transactions: [],
      transactionWindow: read, pendingCoverage: { ...read, basis: 'is_pending-unbounded' } } }, next);
    const asked = structuredClone(next.data);
    for (const account of asked.plan.savingsPoolObservation.accounts) account.evidenceDate = '2026-10-03';
    const since = mem.withLastKnownSavingsDisplay(next.context, first.householdAccountId, later, asked).plan.savingsPoolObservation.accounts[0].earlier.map(e => [e.date, e.value, e.since]);
    const known = JSON.stringify(since) === JSON.stringify([['2026-10-02', 2700, '2026-09-29'], ['2026-09-28', 3000, null]]);
    if (!known) failed++;
    console.log(`  ${known ? 'PASS' : 'FAIL'}  since when an amount stands${known ? '' : '  - ' + JSON.stringify(since)}`);
    const got = [earlier(first.householdAccountId), earlier('invented-other'), earlier('invented-other', false)], want = [['2026-09-28', '2026-09-28'], [null, null], [null, null]];
    const right = JSON.stringify(got) === JSON.stringify(want);
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  another household${right ? '' : '  - ' + JSON.stringify(got)}`);
  }
  assert.equal(failed, 0, failed + ' cases failed');
  console.log('ok: the earlier balance is kept, comes back after a restart, and is saved nowhere');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error.message); process.exit(1); });
