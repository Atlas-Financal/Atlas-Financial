'use strict';
/* The provider's own two times per account say whether its balance holds the posted rows of the same read (balanceHoldsPosted,
 * provider-observe.js): read at or after the bank's last update, both full instants, neither after the fetch. Then a withdrawal of the
 * balance's day is in, with no earlier balance and with any number of rows. A chain of earlier balances (test-savings-day-order.js) that can
 * judge and leaves no way with every withdrawal in stands against it: open, as when nothing is proved.
 * Worked by hand; invented data only. The bank says 5,000 and three goals want 3,000, 700 and 3,100: the third gets 1,300 when the 400 is
 * in. Open: null. `node test/test-savings-times.js [part of a name | 1/2 | 2/2]` */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const { loadStackPage } = require('./lib/budget-page-harness');
const DAY = '2026-10-14', READ = DAY + 'T15:00:00Z', GOALS = [3000, 700, 3100], DUE = ['2026-10-17', '2026-10-20', '2026-10-24'];
const row = (date, amount, more, raw) => ({ fields: { date, amount, category: 'Groceries', account: 'savings', payee: 'Invented movement ' + amount, ...more }, raw });
const out = (amount, more, raw) => row(DAY, amount, more, raw);
const ACCOUNT = { balance_last_update: READ, plaid_last_successful_update: READ };
async function page({ balance = 5000, second = 0, rows = [out(400)], times = {}, secondTimes = {}, asOf = DAY, earlier, change }) {
  const w = H.baseWorld(asOf);
  w.savingsPool = {};
  Object.assign(w.accounts.find(a => a.id === 'savings'), { value: balance, balanceDate: DAY, raw: { ...ACCOUNT, ...times } });
  Object.assign(w.accounts.find(a => a.id === 'savings-dont-touch'), { value: second, balanceDate: DAY, raw: { ...ACCOUNT, ...secondTimes } });
  w.commitments = GOALS.map((amount, i) => ({ id: 'g' + (i + 1), label: 'Invented goal ' + (i + 1), date: DUE[i], amount, confidence: 'confirmed', sinkingFund: true }));
  w.transactions = [row('2026-10-09', -1400, { category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }), ...rows]
    .map(({ fields, raw }, i) => ({ ...H.lm(fields), plaid_metadata: { transaction_id: 'invented-bank-id-' + i }, ...raw }));
  H.productionOpening(w);
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const accounts = data.plan.savingsPoolObservation.accounts, packet = data.liveOverlay.currentPeriodActuals;
  if (earlier) accounts.find(a => a.accountId === 'savings').earlier = earlier.map(([date, value]) => ({ value, date, since: date,
    rows: packet.transactions.filter(tx => tx.atlasAccountId === 'savings' && tx.date <= date).map(tx => [tx.coverageRef, tx.date, Math.round(tx.amount * 100)]) }));
  if (change) change(data, accounts.find(a => a.accountId === 'savings'));
  const shown = await loadStackPage({ data });
  const result = shown.context().recommendation, summary = result.payPeriodViews.find(v => v.timelineRole === 'current').stackSummary;
  const savings = summary.savingsAtBalance || summary.savings, backing = result.savingsFunding.backing;
  return { third: savings.items[2].saved, yes: accounts.map(a => a.holdsPosted === true), backing: [backing.status, backing.reason, backing.funding], surplus: summary.surplus.amount };
}
const EVENING = { balance_last_update: '2026-10-15T03:00:00Z', plaid_last_successful_update: '2026-10-15T03:00:00Z' };
const YES = [true, true], NO = [false, true], AS_BEFORE = 'whatever the page shows without the times';
const flag = name => data => { data.liveOverlay.currentPeriodActuals.transactions.find(t => t.atlasAccountId === 'savings' && t.date === DAY)[name] = true; };
const OLD = Array.from({ length: 18 }, (_, i) => row('2026-10-' + String(3 + i % 9).padStart(2, '0'), 10)), SEVEN = [100, 110, 120, 130, 140, 150, 165].map(amount => out(amount));
// The earlier reading already knew the day's row too; `change` alters what it knew of the first row.
const knewAll = change => (data, account) => {
  account.earlier[0].rows = data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.atlasAccountId === 'savings').map(tx => [tx.coverageRef, tx.date, Math.round(tx.amount * 100)]);
  if (change) change(account.earlier[0].rows.find(([, date]) => date !== DAY));
};
// [name, world, third goal, does each account's time prove it]
const CASES = [
  ['read and update at the same instant', {}, 1300, YES],
  ['read an hour after the update', { times: { plaid_last_successful_update: DAY + 'T14:00:00Z' } }, 1300, YES],
  ['the same instant in another zone', { times: { plaid_last_successful_update: DAY + 'T17:00:00+02:00' } }, 1300, YES],
  ['read one second before the update', { times: { plaid_last_successful_update: DAY + 'T15:00:01Z' } }, null, NO],
  ['a later hour in another zone that is an earlier instant', { times: { balance_last_update: DAY + 'T16:00:00+02:00' } }, null, NO],
  ['no update time', { times: { plaid_last_successful_update: undefined } }, null, NO],
  ['the update time is null', { times: { plaid_last_successful_update: null } }, null, NO],
  ['the update time is empty', { times: { plaid_last_successful_update: '' } }, null, NO],
  ['the update time is no time', { times: { plaid_last_successful_update: 'yesterday' } }, AS_BEFORE, NO],
  ['the update time is a day only', { times: { plaid_last_successful_update: DAY } }, null, NO],
  ['the update time has no zone', { times: { plaid_last_successful_update: DAY + 'T02:00:00' } }, AS_BEFORE, NO],
  ['the update time is a day that does not exist', { times: { plaid_last_successful_update: '2026-02-30T14:00:00Z' } }, AS_BEFORE, NO],
  ['the read has no zone', { times: { balance_last_update: DAY + 'T15:00:00' } }, null, NO],
  ['the read is a day only', { times: { balance_last_update: DAY } }, null, NO],
  ['the read lies after the fetch', { times: { balance_last_update: DAY + 'T18:00:01Z' } }, null, NO],
  ['a balance date of its own that is not the read', { times: { balance_as_of: DAY + 'T10:00:00Z' } }, null, NO],
  ['the withdrawal was entered by hand', { rows: [out(400, {}, { plaid_metadata: null })] }, null, NO],
  ['one the day before was entered by hand', { rows: [out(400), row('2026-10-13', 30, {}, { plaid_metadata: null })] }, null, NO],
  // 03:00 UTC on the 15th is the evening of the 14th for the household: the balance's day is the 14th.
  ['read in the evening, already the next day in UTC', { asOf: '2026-10-15', times: EVENING }, 1300, YES],
  ['the same, the withdrawal of that evening\'s day entered by hand', { asOf: '2026-10-15', times: EVENING, rows: [out(400, {}, { plaid_metadata: null })] }, null, NO],
  ['a pending row', { rows: [out(400), out(30, { pending: true })] }, null, YES],
  ['a pending row of the day after the balance', { asOf: '2026-10-15', rows: [out(400), row('2026-10-15', 30, { pending: true })] }, null, YES],
  ['the withdrawal may stand there twice', { change: flag('pendingPostedAmbiguous') }, AS_BEFORE, YES],
  ['a second withdrawal that may stand there twice', { rows: [out(400), out(150)], change: data => {
    data.liveOverlay.currentPeriodActuals.transactions.find(t => t.atlasAccountId === 'savings' && t.amount === 150).pendingPostedAmbiguous = true; } }, null, YES],
  ['a deposit and a withdrawal that day', { rows: [out(-1000), out(400)] }, 1300, YES],
  ['twenty-five rows in the days before', { rows: [out(400), ...Array.from({ length: 25 }, (_, i) => row('2026-10-' + String(4 + i % 10).padStart(2, '0'), 10 + i))] }, 1300, YES],
  ['100 more the day after the balance', { asOf: '2026-10-15', rows: [out(400), row('2026-10-15', 100)] }, 1200, YES],
  ['two accounts, both proved', { second: 1000, rows: [out(400), out(100, { account: 'savings-dont-touch' })] }, 2300, YES],
  ['two accounts, only one proved', { second: 1000, secondTimes: { plaid_last_successful_update: null }, rows: [out(400), out(100, { account: 'savings-dont-touch' })] }, null, [true, false]],
  // The earlier balance is there. It can judge, except where the case says it cannot.
  ['an earlier balance agrees', { earlier: [['2026-10-12', 5400]] }, 1300, YES],
  ['an earlier balance says the withdrawal is missing', { earlier: [['2026-10-12', 5000]] }, null, YES],
  ['an earlier balance fits a withdrawal of 2.00 only nearly', { rows: [out(2)], earlier: [['2026-10-12', 5000.5]] }, null, YES],
  ['an earlier balance leaves room for one of two', { earlier: [['2026-10-12', 5400]], rows: [out(400), out(150)] }, null, YES],
  ['an earlier balance that nothing explains', { balance: 4950, earlier: [['2026-10-12', 5400]] }, null, YES],
  ['one of four hundred on Saturday or this one, and a balance before both', { earlier: [['2026-10-12', 5400], ['2026-10-08', 5400]], rows: [row('2026-10-10', 400), out(400)] }, null, YES],
  ['both fit when the balance before both says so', { earlier: [['2026-10-12', 5400], ['2026-10-08', 5800]], rows: [row('2026-10-10', 400), out(400)] }, 1300, YES],
  // Accepted: a chain that cannot judge does not speak against the times, so they stand, although here less may be backed.
  ['a row it knew is gone, so it cannot judge', { earlier: [['2026-10-12', 5100]], change: (data, account) => { account.earlier[0].rows.push(['invented-gone', '2026-10-11', 9000]); } }, 1300, YES],
  // The balance hasn't moved although new rows don't cancel out; with this many rows the chain cannot judge.
  ['seven new withdrawals among twenty-five rows, the balance unmoved', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5000]] }, null, YES],
  ['the same seven, and the balance moved with them', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5915]] }, 1300, YES],
  // Accepted: any other amount leaves it to the times.
  ['the same seven, and the balance moved by another amount', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5300]] }, 1300, YES],
  ['new rows that cancel out', { rows: [...OLD, out(500), out(-500)], earlier: [['2026-10-12', 5000]] }, 1300, YES],
  ['the same amount and no new row', { rows: [...OLD, out(400)], earlier: [['2026-10-12', 5000]], change: knewAll() }, 1300, YES],
  ['no new row, one had another amount then', { rows: [...OLD, out(400)], earlier: [['2026-10-12', 5000]], change: knewAll(row => { row[2] += 500; }) }, 1300, YES],
  // Allowed: such a row counts as new, so the goal waits until the balance moves.
  ['no new row, one had another reference then', { rows: [...OLD, out(400)], earlier: [['2026-10-12', 5000]], change: knewAll(row => { row[0] = 'invented-old-reference'; }) }, null, YES],
  ['a new withdrawal, and a known one of the same amount has only left the window', { rows: [...OLD, out(400)], earlier: [['2026-10-12', 5000]],
    change: (data, account) => { account.earlier[0].rows.push(['invented-old-reference', '2026-08-20', 40000]); } }, null, YES],
  ['a balance carried from an earlier read', { change: data => { data.plan.savingsPoolObservation.carried = 'last-good-refresh'; } }, null, YES],
];
async function main() {
  const half = /^([12])\/2$/.exec(process.argv[2] || '');
  let failed = 0;
  for (const [i, [name, world, third, yes]] of CASES.entries()) {
    if (half ? i % 2 !== half[1] - 1 : process.argv[2] && !name.includes(process.argv[2])) continue;
    const p = await page(world);
    // Backing and Surplus as without the times.
    const bare = await page({ ...world, change: (data, account) => { if (world.change) world.change(data, account); for (const a of data.plan.savingsPoolObservation.accounts) delete a.holdsPosted; } });
    const got = [p.third, p.yes, p.backing, p.surplus], want = [third === AS_BEFORE ? bare.third : third, yes, bare.backing, bare.surplus], right = JSON.stringify(got) === JSON.stringify(want);
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  ${name}${right ? '' : '  - ' + JSON.stringify(got) + ' for ' + JSON.stringify(want)}`);
  }
  console.log(failed ? `\n${failed} cases FAILED` : '\nok: the times prove it, and only as far as they reach');
  process.exitCode = failed ? 1 : 0;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
