'use strict';
/* A withdrawal from Savings on the day of the bank's own balance: is it in that balance already? An earlier balance of the same account,
 * rolled forward with every posted row, can prove it. Proved in: the goals are poured from the balance as it stands. Proved still to
 * leave: from the balance less that day's withdrawals. Not proved: both pours, blank where they differ (test-savings-two-pours.js).
 * The bank may stand up to 1.00 higher for interest it has not posted; another answer within 2.00 leaves the order open.
 * Permission, backing and new contributions stay withheld that day either way. Every figure is worked by hand; invented data only.
 * `node test/test-savings-day-order.js [part of a name | 1/2 | 2/2]` */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const { loadStackPage } = require('./lib/budget-page-harness');

const DAY = '2026-10-14', BEFORE = '2026-10-12', GOALS = [3000, 700, 3100, 3600, 800];
const DUE = ['2026-10-17', '2026-10-20', '2026-10-24', '2026-10-27', '2026-10-30'];
const row = (date, amount, more) => ({ date, amount, category: 'Groceries', account: 'savings', payee: 'Invented movement ' + amount, ...more });
const out = (amount, more) => row(DAY, amount, more);
const cents = value => Math.round(value * 100);
// `earlier`: the balance the server had on BEFORE, or several, newest first: [day, balance, first day of that amount or null]. Of each it knew
// every row up to its first day, but not those `unseen`.
async function page({ balance = 5000, second = 0, goals = GOALS, rows = [out(400)], earlier, earlierSecond, on = BEFORE, asOf = DAY, balanceDay = asOf, unseen = () => false, change }) {
  const w = H.baseWorld(asOf);
  w.savingsPool = {};
  Object.assign(w.accounts.find(a => a.id === 'savings'), { value: balance, balanceDate: balanceDay });
  Object.assign(w.accounts.find(a => a.id === 'savings-dont-touch'), { value: second, balanceDate: balanceDay });
  w.commitments = goals.map((amount, i) => ({ id: 'g' + (i + 1), label: 'Invented goal ' + (i + 1), date: DUE[i], amount, confidence: 'confirmed', sinkingFund: true }));
  w.tags = goals.map((_, i) => ({ id: 201 + i, name: 'Invented goal ' + (i + 1) }));
  w.links = goals.map((_, i) => ({ tagId: 201 + i, goalRef: { kind: 'commitment', id: 'g' + (i + 1) }, occurrenceDate: DUE[i], effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' }));
  w.transactions = [{ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }, ...rows].map(H.lm);
  H.productionOpening(w);
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const known = (id, to) => data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.atlasAccountId === id && tx.pending === false && tx.date <= to && !unseen(tx))
    .map(tx => [tx.coverageRef, tx.date, cents(tx.amount)]);
  const accounts = data.plan.savingsPoolObservation.accounts;
  for (const [id, value] of [['savings', earlier], ['savings-dont-touch', earlierSecond]])
    if (value !== undefined) accounts.find(a => a.accountId === id).earlier = (Array.isArray(value) ? value : [[on, value]])
      .map(([date, amount, since = date]) => ({ value: amount, date, since, rows: known(id, since || date) }));
  if (change) change(data, accounts.find(a => a.accountId === 'savings'));
  const shown = await loadStackPage({ data });
  assert.equal(shown.status(), 'rendered');
  const result = shown.context().recommendation, view = result.payPeriodViews.find(v => v.timelineRole === 'current');
  const summary = view.stackSummary, savings = summary.savingsAtBalance || summary.savings;
  assert.ok(shown.selectPeriod(view.start) !== false);
  return { open: !!summary.savingsAtBalance, saved: Array.from(savings.items, i => i.saved), needed: Array.from(savings.items, i => i.needed), totals: savings.totals,
    badges: Array.from(savings.details || [], d => d.fundedEitherOrder === true || !summary.savingsAtBalance && d.fundingBasis?.funded === true),
    backing: result.savingsFunding.backing, surplus: summary.surplus.amount,
    card: shown.blockHtml('cards').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}
const BLANK = [3000, 700, null, 0, 0], third = amount => [3000, 700, amount, 0, 0];
// [name, world, saved per goal]. `null` for the third goal: open, exactly as before.
const CASES = [
  ['nothing earlier is known', {}, BLANK],
  ['the balance holds the withdrawal', { earlier: 5400 }, third(1300)],
  ['the withdrawal is still to leave', { earlier: 5000 }, third(900)],
  ['1.00 of interest not posted', { earlier: 5400, balance: 5001 }, third(1301)],
  ['1.01 more than the rows say', { earlier: 5400, balance: 5001.01 }, BLANK],
  ['0.01 less than the rows say', { earlier: 5400, balance: 4999.99 }, BLANK],
  ['50 left the bank without a row', { earlier: 5400, balance: 4950 }, BLANK],
  ['two withdrawals, both in', { earlier: 5550, rows: [out(400), out(150)] }, third(1300)],
  ['two withdrawals, both still to leave', { earlier: 5000, rows: [out(400), out(150)] }, third(750)],
  ['two withdrawals, one in', { earlier: 5400, rows: [out(400), out(150)] }, BLANK],
  ['a deposit that day, both in', { earlier: 4400, rows: [out(400), out(-1000)] }, third(1300)],
  ['a deposit that day is in, the withdrawal is not', { earlier: 4000, rows: [out(400), out(-1000)] }, third(900)],
  ['a deposit that hides the withdrawal', { earlier: 5000, rows: [out(400), out(-400)] }, BLANK],
  ['a row between the two days', { earlier: 5480, rows: [row('2026-10-13', 80), out(400)] }, third(1300)],
  ['as much on the earlier balance\'s own day', { earlier: 5400, rows: [row(BEFORE, 400), out(400)] }, BLANK],
  ['250 on the earlier balance\'s own day', { earlier: 5400, rows: [row(BEFORE, 250), out(400)] }, BLANK],
  ['the same, and a still earlier balance holds it out', { earlier: [[BEFORE, 5400], ['2026-10-09', 5650]], rows: [row(BEFORE, 250), out(400)] }, third(1300)],
  ['as much from before that the server saw only later', { earlier: 5400, rows: [row('2026-10-03', 400), out(400)], unseen: tx => tx.date === '2026-10-03' }, BLANK],
  ['as much from the day before that it had seen', { earlier: 5400, rows: [row('2026-10-11', 400), out(400)] }, BLANK],
  ['the same after a still earlier balance', { earlier: [[BEFORE, 5400], ['2026-10-09', 5800]], rows: [row('2026-10-11', 400), out(400)] }, third(1300)],
  // The bank's balance of a long weekend can lack rows its own feed already shows.
  ['as much on Saturday, and only that is in', { earlier: 5400, rows: [row('2026-10-10', 400), out(400)] }, BLANK],
  ['300 on Saturday, and only that is in', { earlier: 5300, rows: [row('2026-10-10', 300), out(400)] }, third(900)],
  ['300 on Saturday, in both balances or in none', { earlier: 5400, rows: [row('2026-10-10', 300), out(400)] }, BLANK],
  ['a deposit on Saturday that came in with the withdrawal', { earlier: 5000, rows: [row('2026-10-10', -400), out(400)] }, BLANK],
  ['300 the day before, in no balance yet', { earlier: 5400, rows: [row('2026-10-13', 300), out(400)] }, BLANK],
  ['seven days before the earlier balance', { earlier: 5400, rows: [row('2026-10-05', 400), out(400)] }, BLANK],
  ['eight days before the earlier balance', { earlier: 5400, rows: [row('2026-10-04', 400), out(400)] }, third(1300)],
  ['an amount that repeats since Friday, a row from before', { earlier: [[BEFORE, 5400, '2026-10-09']], rows: [row('2026-10-03', 400), out(400)] }, BLANK],
  ['the same amount shown for the first time', { earlier: 5400, rows: [row('2026-10-03', 400), out(400)] }, third(1300)],
  ['an amount that repeats for two weeks, a row from twelve days before', { earlier: [[BEFORE, 5400, '2026-09-30']], rows: [row('2026-09-30', 400), out(400)] }, BLANK],
  ['the same, a row from thirteen days before', { earlier: [[BEFORE, 5400, '2026-09-30']], rows: [row('2026-09-29', 400), out(400)] }, third(1300)],
  // A deposit in either place shows the same or less; a withdrawal in doubt would show more.
  ['0.35 of interest on Saturday', { earlier: 5400, rows: [row('2026-10-10', -0.35), out(400)] }, third(1300)],
  ['12 of interest between the two days', { earlier: 5388, rows: [row('2026-10-13', -12), out(400)] }, third(1300)],
  ['1,000 paid in on Friday, an amount of unknown beginning', { earlier: [[BEFORE, 5400, null]], rows: [row('2026-10-09', -1000), out(400)] }, third(1300)],
  ['the same, and the withdrawal is still to leave', { earlier: [[BEFORE, 5000, null]], rows: [row('2026-10-09', -1000), out(400)] }, third(900)],
  ['0.35 of a fee on Saturday', { earlier: 5400, rows: [row('2026-10-10', 0.35), out(400)] }, BLANK],
  ['an amount of unknown beginning, a row from twelve days before', { earlier: [[BEFORE, 5400, null]], rows: [row('2026-09-30', 400), out(400)] }, BLANK],
  ['the same unknown, a row from thirteen days before', { earlier: [[BEFORE, 5400, null]], rows: [row('2026-09-29', 400), out(400)] }, third(1300)],
  // The server's rows begin on Sep 1.
  ['an amount of unknown beginning, and the rows do not reach back far enough', { earlier: [['2026-09-12', 5400, null]] }, BLANK],
  ['the same, a day later, so they do reach back', { earlier: [['2026-09-13', 5400, null]] }, third(1300)],
  ['the same, and its beginning is known', { earlier: [['2026-09-12', 5400]] }, third(1300)],
  ['more rows than are tried', { earlier: 5000 + 4088 + 400, rows: [out(400), ...Array.from({ length: 9 }, (_, i) => row('2026-10-13', 8 * 2 ** i))] }, null],
  ['a withdrawal of 2.00', { earlier: 5002, rows: [out(2)] }, BLANK],
  ['a withdrawal of 2.01', { earlier: 5002.01, rows: [out(2.01)] }, third(1300)],
  ['the next bank day', { asOf: '2026-10-15' }, third(1300)],
  ['an earlier reading of the same day', { earlier: 5400, on: DAY, unseen: () => true }, BLANK],
  ['an earlier balance from before the rows begin', { earlier: 5400, change: (data, account) => { Object.assign(account.earlier[0], { date: '2026-08-01', since: '2026-08-01' }); } }, BLANK],
  ['the withdrawal had another day then', { earlier: 5400, change: (data, account) => {
    const tx = data.liveOverlay.currentPeriodActuals.transactions.find(t => t.atlasAccountId === 'savings');
    account.earlier[0].rows.push([tx.coverageRef, '2026-10-13', 40000]); } }, BLANK],
  ['a row it had seen is gone', { earlier: 5400, change: (data, account) => { account.earlier[0].rows.push(['invented-gone', '2026-10-11', 9000]); } }, BLANK],
  ['a row still pending', { earlier: 5400, rows: [out(400), row('2026-10-13', 30, { pending: true })] }, null],
  ['a row of the day after, still pending', { earlier: 5400, asOf: '2026-10-15', balanceDay: DAY, rows: [out(400), row('2026-10-15', 30, { pending: true })] }, null],
  ['a row whose posting is not confirmed', { earlier: 5480, rows: [row('2026-10-13', 80), out(400)], always: true, change: data => {
    data.liveOverlay.currentPeriodActuals.transactions.find(t => t.atlasAccountId === 'savings' && t.date === '2026-10-13').savingsPostingEvidence = null; } }, null],
  ['a row that may stand there twice', { earlier: 5480, rows: [row('2026-10-13', 80), out(400)], change: data => {
    data.liveOverlay.currentPeriodActuals.transactions.find(t => t.atlasAccountId === 'savings' && t.date === '2026-10-13').pendingPostedAmbiguous = true; } }, BLANK],
  ['two accounts, each its own order', { earlier: 5400, second: 1000, earlierSecond: 1000, rows: [out(400), out(100, { account: 'savings-dont-touch' })] }, third(2200)],
  ['two accounts, one not proved', { earlier: 5400, second: 1000, rows: [out(400), out(100, { account: 'savings-dont-touch' })] }, BLANK],
  ['a transfer that stands in both accounts', { earlier: 5000, second: 300, earlierSecond: 0, rows: [out(400),
    out(300, { category: 'Transfer', payee: 'AB123 TFR-TO 9999999' }), out(-300, { account: 'savings-dont-touch', category: 'Transfer', payee: 'AB123 TFR-FR 9999999' })] }, null],
  ['for goal 1, in', { earlier: 5400, rows: [out(400, { tagIds: [201], category: 'Trip' })] }, [2600, 700, 1700, 0, 0]],
  ['for goal 1, still to leave', { earlier: 5000, rows: [out(400, { tagIds: [201], category: 'Trip' })] }, [2600, 700, 1300, 0, 0]],
  ['for goal 1 and in, and 100 more the day after the balance', { earlier: 5400, asOf: '2026-10-15', balanceDay: DAY,
    rows: [out(400, { tagIds: [201], category: 'Trip' }), row('2026-10-15', 100)] }, [2600, 700, 1600, 0, 0]],
  ['still to leave, and the last goal has no known amount', { earlier: 5000, goals: [3000, 700, 3100, 3600, null] }, [3000, 700, null, 0, null]],
];
const plains = new Map(), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function main() {
  let failed = 0, checks = 0;
  const half = /^([12])\/2$/.exec(process.argv[2] || ''), skip = (name, i) => half ? i % 2 !== half[1] - 1 : !!process.argv[2] && !name.includes(process.argv[2]);
  for (const [i, [name, world, saved]] of CASES.entries()) {
    if (skip(name, i)) continue;
    const p = await page(world), wrong = [], is = (what, got, want) => { checks++; if (!same(got, want)) wrong.push(`${what} ${JSON.stringify(got)} for ${JSON.stringify(want)}`); };
    // As before: the same world without the earlier balance, to the cent.
    const bare = { ...world, earlier: undefined, earlierSecond: undefined, change: world.always ? world.change : undefined, unseen: undefined }, key = JSON.stringify(bare);
    if (!plains.has(key)) plains.set(key, await page(bare));
    const plain = plains.get(key);
    if (saved === null || saved.includes(null)) { if (saved) is('saved', p.saved, saved); else is('third goal', p.saved[2], null); is('open', p.open, true); }
    else {
      is('saved', p.saved, saved); is('open', p.open, false);
      is('total saved', p.totals.saved, saved.reduce((a, b) => a + b)); is('balance', p.totals.balance, (world.balance ?? 5000) + (world.second || 0));
    }
    is('needed', p.needed, plain.needed); is('surplus', p.surplus, plain.surplus);
    is('backing', [p.backing.status, p.backing.reason, p.backing.funding], [plain.backing.status, plain.backing.reason, plain.backing.funding]);
    if (wrong.length) failed++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.length ? '  - ' + wrong.join('; ') : ''}`);
  }
  // The badge and what is left over follow the proved order, no further.
  for (const [i, [name, world, saved, badge, spare]] of [
    ['badge, in', { earlier: 5400, goals: [3000, 700, 1250] }, [3000, 700, 1250], true, 50],
    ['badge, still to leave', { earlier: 5000, goals: [3000, 700, 1250] }, [3000, 700, 900], false, 0],
    ['badge, open', { goals: [3000, 700, 1250] }, [3000, 700, null], false, null],
    ['left over, in', { earlier: 5400, goals: [3000, 700] }, [3000, 700], undefined, 1300],
    ['left over, still to leave', { earlier: 5000, goals: [3000, 700] }, [3000, 700], undefined, 900],
    ['left over, open', { goals: [3000, 700] }, [3000, 700], undefined, null]].entries()) {
    if (skip(name, i)) continue;
    const p = await page(world), got = [p.saved, p.badges[2], p.totals.unallocated, /Unallocated/.test(p.card)], want = [saved, badge, spare, !!spare];
    checks++; if (!same(got, want)) failed++;
    console.log(`  ${same(got, want) ? 'PASS' : 'FAIL'}  ${name}${same(got, want) ? '' : '  - ' + JSON.stringify(got) + ' for ' + JSON.stringify(want)}`);
  }
  console.log(failed ? `\n${failed} cases FAILED` : `\nAll ${checks} checks passed`);
  process.exitCode = failed ? 1 : 0;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
