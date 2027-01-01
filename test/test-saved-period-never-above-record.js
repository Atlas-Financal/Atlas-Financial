'use strict';
/* After a pay period is saved, what comes later may lower its shown Surplus, never raise it above the saved record (#2890).
 * Real refresh path and both savers, an archive in memory, an invented household. By hand, September 18 to October 1:
 * pay 3,100 - bills 250 - minimums 82 - groceries 820 = 1,948, and that is saved on October 2.
 *   A refund of 30 or 150 that comes after the save: 1,948 stands.    A purchase of 80 that comes late: 1,868.
 *   80 and a refund of 30: 50 more than saved, 1,898, in one reading or the refund first and the purchase later.
 *   150 bought on the card and repaid: 970 spent, 1,798 saved, and the refund later changes nothing.
 *   A refund of 30 the record already has: 790 spent, 1,978 saved. Gone from the ledger: 1,948. Back under another id: 1,978.
 * `node test/test-saved-period-never-above-record.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity, closeConnections: true });
driver.setMap(H.accountMap);

const P = '2026-09-18', END = '2026-10-01', NEXT = '2026-10-02', NEXTEND = '2026-10-15', MINIMUMS = 82;
const LATE = at('2026-10-05', 8), LATER = at('2026-10-06', 8);
const row = (id, cents, more = {}) => ({ id, acct: 'chequing-b', date: '2026-09-28', cents, cat: 'Groceries', payee: 'Invented Store', from: at('2026-09-28', 8), ...more });
const base = row(9100, 82000, { date: '2026-09-25', from: at('2026-09-25', 8) });
const refund = (cents, from, more) => row(9110, -cents, { from, ...more }), purchase = from => row(9120, 8000, { from });
const payment = { date: '2026-09-22', from: at('2026-09-22', 8), cat: 'Transfer' };
const repaid = [row(9130, 15000, { acct: 'travelvisa', date: '2026-09-20', cat: 'Household' }),
  row(9131, 15000, { ...payment, acct: 'chequing-a', payee: 'TV123 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
  row(9132, -15000, { ...payment, acct: 'travelvisa', payee: 'PAYMENT - THANK YOU' })];
const SAVED = { groceries: 820 };
const EXTERNAL = 99009, OTHER = 99010;
const outside = [row(9140, 20000, { acct: null, cat: 'Transfer', payee: 'ZZ919 TFR-TO', raw: { plaid_account_id: EXTERNAL } }),
  row(9141, -20000, { acct: 'chequing-a', cat: 'Transfer', payee: 'ZZ919 TFR-FR', until: LATE }),
  row(9141, -20000, { acct: 'chequing-a', cat: 'Transfer', payee: 'ZZ919 TFR-FR', from: LATE, raw: { category_id: OTHER } })];
// `steps`: from which reading on, the Surplus and the Budget's rows. Before the first of them, the record as saved.
const CASES = [
  ['outside 200 filed as Other income after save', { rows: [base, ...outside], saved: [1948, SAVED], outside: true }],
  ['a refund of 30 after the save', { rows: [base, refund(3000, LATE)], saved: [1948, SAVED], restarts: true }],
  ['a refund of 150 after the save', { rows: [base, refund(15000, LATE)], saved: [1948, SAVED] }],
  ['a refund of 30 after the save in a category the record does not have', { rows: [base, refund(3000, LATE, { cat: 'Fuel' })], saved: [1948, SAVED] }],
  ['a card purchase of 150 repaid, its refund after the save', { rows: [base, ...repaid, row(9133, -15000, { acct: 'travelvisa', cat: 'Household', from: LATE })],
    saved: [1798, { groceries: 820, household: 150 }] }],
  ['a purchase of 80 after the save', { rows: [base, purchase(LATE)], saved: [1948, SAVED], steps: [['2026-10-05', 1868, { groceries: 900 }]], restarts: true }],
  ['80 and a refund of 30 in one reading', { rows: [base, purchase(LATE), refund(3000, LATE)], saved: [1948, SAVED], steps: [['2026-10-05', 1898, { groceries: 870 }]] }],
  ['a refund of 30 first, a purchase of 80 later', { rows: [base, refund(3000, LATE), purchase(LATER)], saved: [1948, SAVED], steps: [['2026-10-06', 1898, { groceries: 870 }]] }],
  ['a purchase of 80 first, a refund of 150 later', { rows: [base, purchase(LATE), refund(15000, LATER)], saved: [1948, SAVED],
    steps: [['2026-10-05', 1868, { groceries: 900 }], ['2026-10-06', 1948, SAVED]] }],
  ['a purchase moved to another category', { rows: [{ ...base, until: LATE }, { ...base, cat: 'Fuel', from: LATE }], saved: [1948, SAVED],
    steps: [['2026-10-05', 1948, { groceries: 0, fuel: 820 }]] }],
  ['a refund in the record goes, and comes back under another id', { rows: [base, refund(3000, at('2026-09-28', 8), { until: LATE }), refund(3000, LATER, { id: 9111 })],
    saved: [1978, { groceries: 790 }], steps: [['2026-10-05', 1948, SAVED], ['2026-10-06', 1978, { groceries: 790 }]], restarts: true }],
  ['a refund of 150, and then the next period is saved too', { rows: [base, refund(15000, LATE)], saved: [1948, SAVED], older: true }],
  ['a purchase of 80, and then the next period is saved too', { rows: [base, purchase(LATE)], saved: [1948, SAVED], steps: [['2026-10-05', 1868, { groceries: 900 }]], older: true }],
];
const READS = ['2026-10-03', '2026-10-05', '2026-10-06'], OLDER = ['2026-10-05', '2026-10-16', '2026-10-18'];

async function play(saver, start, { rows: list, saved, steps = [], older, outside }) {
  const shared = { rows: [], picture: null }, session = driver.session(shared), rows = rowsFor({ rows: () => list }), seen = [], wrong = [];
  driver.setMap(outside ? { ...H.accountMap, mappings: [...H.accountMap.mappings, { providerAccountId: String(EXTERNAL), atlasRole: 'household-external', externalId: 'invented-outside' }] } : H.accountMap);
  const read = (date, hour) => {
    const t = at(date, hour), snapshot = H.snapshot(rows, t - 600000);
    if (outside) { snapshot.categories = [...snapshot.categories, { id: OTHER, name: 'Other income', is_income: true }];
      snapshot.accounts.push({ ...snapshot.accounts[0], id: EXTERNAL, name: 'Invented outside', display_name: 'Invented outside', balance: '0' }); }
    return [H.canonical(), H.iso(t), snapshot];
  };
  const records = () => shared.rows.map(item => item.record).filter(text => { const { kind, period } = JSON.parse(text).content; return kind === 'closing' && period.start === P; });
  const save = async (date, period) => {
    if (saver === 'the refresh') return session.refresh(...read(date, 8));
    await session.refresh(...read(date, 7.5), 'ok', false);
    assert.ok(['appended', 'duplicate'].includes(await session.timed(...read(date, 8), period)), 'saved by the timer');
  };
  await session.refresh(...read(END, 20), 'ok', false);
  await save(NEXT, { start: P, end: END });
  const record = records();
  assert.equal(record.length, 1, 'one saved record');
  for (const date of older ? OLDER : READS) {
    // The new server starts after the late rows were read: with the kept picture, or without it.
    if (date === (older ? '2026-10-18' : '2026-10-06') && start !== 'one server') { if (start === 'no kept picture') shared.picture = null; session.restart(); }
    if (date === '2026-10-16') await save(date, { start: NEXT, end: NEXTEND });
    const { data } = await session.refresh(...read(date, 12)), view = driver.advise(data).payPeriodViews.find(item => item.start === P);
    const [, surplus, budget] = [...steps].reverse().find(([from]) => date >= from) || [null, ...saved], summary = view.stackSummary;
    const shown = Object.fromEntries(view.householdBudget.filter(item => !item.informational && (item.spent || Object.hasOwn(budget, item.id))).map(item => [item.id, item.spent]));
    seen.push(date.slice(5) + ' ' + summary.surplus.amount + '/' + view.budgetHold);
    const spent = Object.values(budget).reduce((sum, amount) => sum + amount, 0);
    try {
      assert.deepEqual([summary.surplus.amount, view.budgetHold, summary.surplusCredit.amount, shown], [surplus, spent, MINIMUMS, budget]);
      if (outside) { assert.ok(view.capturedClose); assert.equal(summary.income.other.amount, 700); assert.equal(summary.income.total.amount, 3100);
        if (date >= '2026-10-05') { const rebuilt = driver.advise({ ...data, periodHistory: [] }).payPeriodViews.find(item => item.start === P);
          assert.equal(rebuilt.stackSummary.income.other.amount, 900, 'late filing is visible to the live calculation'); } }
      // Nothing is "updated" where the record stands.
      if (budget === saved[1]) assert.equal(view.budgetRevision, undefined, 'no revision');
      assert.deepEqual(records(), record, 'the saved record itself never changes');
    } catch (error) { wrong.push(date + ': ' + error.message); }
  }
  if (process.argv[3] === 'show') console.log('   ' + seen.join('  '));
  assert.deepEqual(wrong, []);
}

(async () => {
  await driver.ready;
  let run = 0, failed = 0;
  for (const [name, sc] of CASES) for (const saver of ['the refresh', 'the timer']) for (const start of sc.older ? ['no kept picture'] : sc.restarts ? ['one server', 'a new server', 'no kept picture'] : ['one server']) {
    const title = `${name}, saved by ${saver}, ${start}`;
    if (process.argv[2] && !title.includes(process.argv[2])) continue;
    run++;
    try { await play(saver, start, sc); console.log('ok - ' + title); } catch (error) { failed++; console.log('NOT OK - ' + title + '\n  ' + String(error.message).replace(/\n/g, '\n  ')); }
  }
  assert.ok(run, 'a case ran');
  console.log(`${run - failed} of ${run}`);
  driver.close();
  process.exit(failed ? 1 : 0);
})();
