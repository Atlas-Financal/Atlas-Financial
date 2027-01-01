'use strict';
/* Owner's wish of 2027-01-01: money the second earner moves from the outside account to Bills or Weekly, and that the ledger files under
 * an income category such as "Other income", is Other income once, in the period it reaches the household. The pay itself, known at its
 * source, never counts a second time. Played through the real refresh, the page and both savers. Everything invented.
 *
 * Hand arithmetic. Main pay 1,000 a period, second pay 700 on Oct 16, coaching 200. Groceries: 400 planned, nothing spent, so the Budget
 * takes 400 while the period runs and 0 once it is over. Figures: Surplus / total income / second pay / Other income.
 *   Without coaching: 1,000 + 700 = 1,700, running 1,300, finished 1,700. With it: 1,900, running 1,500, finished 1,900.
 *   Coaching 400: 2,100, running 1,700, finished 2,100. The next period: 1,000, running 600, with coaching 200 there 1,200 and 800.
 * `node test/test-coaching-other-income.js [part of a name]` */
const T = require('./lib/second-pay-timeline');
const { atSource, moved, row } = T;
const MARK = 777, categories = [{ id: MARK, name: 'Other income', is_income: true }];
const OCT = { start: '2026-10-09', payday: '2026-10-16', plan: 700, categories, reserve: true };
const YEAR = { start: '2026-12-18', payday: '2026-12-31', plan: 700, categories, reserve: true };
// One bank transfer, both sides. `credit`: what the ledger did with the receiving side.
const transfer = (from, to, date, amount, ref, category, credit = {}) => [row(from, date, amount, ref + ' TFR-TO', 'Transfer'),
  row(to, date, -amount, ref + ' TFR-FR', category, credit)];
const coaching = (date, amount = 200, { to = 'bills', ref = 'AB123', category = MARK, ...credit } = {}) => transfer('source', to, date, amount, ref, category, credit);
const salary = [atSource('2026-10-16', 700), ...moved('2026-10-16', 700, 'QX731')];
const split = raw => [atSource('2026-10-16', 700), row('source', '2026-10-19', 900, 'AB123 TFR-TO', 'Transfer'),
  row('bills', '2026-10-19', -700, 'AB123 TFR-FR', 'Transfer', { raw }), row('bills', '2026-10-19', -200, 'AB123 TFR-FR', MARK, { raw })];
const back = row('bills', '2026-10-20', 150, 'CD456 TFR-TO', 'Transfer'), backIn = row('source', '2026-10-20', -150, 'CD456 TFR-FR', 'Transfer');

const PLAIN = '1300 / 1700 / 700 / 0', PLAIN_OVER = '1700 / 1700 / 700 / 0', WITH = '1500 / 1900 / 700 / 200', WITH_OVER = '1900 / 1900 / 700 / 200', NEXT = '600 / 1000 / none / 0';
const before = '2026-10-14', running = '2026-10-20', over = '2026-10-23';
const counted = { [running]: [WITH], [over]: [WITH_OVER, NEXT] }, nothing = { [running]: [PLAIN], [over]: [PLAIN_OVER, NEXT] };
// Per day: [first period on the page, second period on the page]. On a day after a period both savers hold the same as the page, unless a third
// entry says otherwise: a pending row that is gone holds the save for five more days on which the account delivered data, as before.
const CASES = [
  ['1a. pay first, then coaching', { ...OCT, rows: [...salary, ...coaching('2026-10-19')] }, counted],
  ['1b. coaching first, then the pay', { ...OCT, rows: [...coaching('2026-10-13'), ...salary] }, { [before]: ['1500 / 1900 / plan 700 / 200'], ...counted }],
  ['1c. coaching of more than half a pay, before the pay', { ...OCT, rows: [...coaching('2026-10-13', 400), ...salary] },
    { [before]: ['1700 / 2100 / plan 700 / 400'], [over]: ['2100 / 2100 / 700 / 400', NEXT] }],
  ['1d. two sides a weekend apart, the outside account named in the payee', { ...OCT, rows: [...salary, row('source', '2026-10-16', 200, 'AB123 TFR-TO', 'Transfer'),
    row('bills', '2026-10-19', -200, 'From tennis income', MARK, { originalName: 'AB123 TFR-FR' })] }, counted],
  ['1e. the same money paid straight into Bills by a stranger, for comparison', { ...OCT, rows: [...salary, row('bills', '2026-10-19', -200, 'Invented pupil', MARK)] }, counted],
  ['2. coaching not marked', { ...OCT, rows: [...salary, ...coaching('2026-10-19', 200, { category: 'Transfer' })] }, nothing],
  ['3a. one transfer split in two, one part marked', { ...OCT, rows: split({ split_parent_id: 990001 }) }, counted],
  ['3b. the same in the older ledger shape', { ...OCT, rows: split({ parent_id: 990001 }) }, counted],
  ['4. the same transfer marked whole, not split', { ...OCT, rows: [atSource('2026-10-16', 700), ...coaching('2026-10-19', 900)] }, nothing],
  // 150 back to the outside account leaves Bills: the Surplus is 150 lower, as it was before, with or without coaching.
  ['5a. money back to the outside account', { ...OCT, rows: [...salary, back, backIn] }, { [running]: ['1150 / 1700 / 700 / 0'], [over]: ['1550 / 1700 / 700 / 0', NEXT] }],
  ['5b. the same beside marked coaching', { ...OCT, rows: [...salary, ...coaching('2026-10-19'), back, backIn] }, { [running]: ['1350 / 1900 / 700 / 200'], [over]: ['1750 / 1900 / 700 / 200', NEXT] }],
  ['6. on the last day, first seen the next day', { ...OCT, rows: [...salary, ...coaching('2026-10-22').map(r => ({ ...r, seen: '2026-10-23' }))] },
    { '2026-10-22': [PLAIN], [over]: [WITH_OVER, NEXT] }],
  ['7. pending first, then posted', { ...OCT, rows: [...salary, ...coaching('2026-10-19', 200, { pending: true }).map(r => ({ ...r, pending: true, gone: '2026-10-21' })),
    ...coaching('2026-10-19').map(r => ({ ...r, seen: '2026-10-21' }))] }, { [running]: [PLAIN], '2026-10-21': [WITH], [over]: [WITH_OVER, NEXT, 'not saved'],
      ...Object.fromEntries([24, 25, 26, 27, 28, 29].map(day => ['2026-10-' + day, []])), '2026-10-30': [WITH_OVER, NEXT] }],
  ['8a. Savings to Bills, marked', { ...OCT, rows: [...salary, ...transfer('savings', 'bills', '2026-10-19', 250, 'AB123', MARK)] }, nothing],
  ['8b. Bills to Savings, marked', { ...OCT, rows: [...salary, ...transfer('bills', 'savings', '2026-10-19', 250, 'AB123', MARK)] }, nothing],
  ['8c. Weekly to Bills, marked', { ...OCT, rows: [...salary, ...transfer('weekly', 'bills', '2026-10-19', 250, 'AB123', MARK)] }, nothing],
  ['8d. marked, its other side not in the ledger', { ...OCT, rows: [...salary, coaching('2026-10-19')[1]] }, nothing],
  ['9a. the pay itself marked by mistake', { ...OCT, rows: [atSource('2026-10-16', 700), ...coaching('2026-10-16', 700)] }, nothing],
  ['9b. the same, moved in the next period', { ...YEAR, rows: [atSource('2026-12-31', 700), ...coaching('2027-01-02', 700)] },
    { '2027-01-04': [PLAIN_OVER, NEXT], '2027-01-15': [PLAIN_OVER, '1000 / 1000 / none / 0'] }],
  ['9c. the same, on a read that starts after the deposit', { ...YEAR, rows: [atSource('2026-12-31', 700), ...coaching('2027-01-02', 700)],
    windowStart: day => (day >= '2027-01-15' ? '2027-01-01' : '2026-09-01') }, { '2027-01-04': [PLAIN_OVER, NEXT], '2027-01-15': [null, '1000 / 1000 / none / 0'] }],
  ['10a. coaching into Weekly', { ...OCT, rows: [...salary, ...coaching('2026-10-19', 200, { to: 'weekly' })] }, counted],
  ['10b. coaching in the next period', { ...OCT, rows: [...salary, ...coaching('2026-10-26')] },
    { '2026-10-26': [PLAIN_OVER, '800 / 1200 / none / 200'], '2026-11-06': [PLAIN_OVER, '1200 / 1200 / none / 200'] }],
];

const text = (v, other) => (v ? [v.surplus, v.income, v.second, other ?? v.other].join(' / ') : 'not saved');
// The saved record names the total and the second pay; what is left beside the main pay of 1,000 is Other income.
const kept = v => text(v, v && Math.round((v.income - 1000 - (Number(v.second) || 0)) * 100) / 100);
(async () => {
  let failures = 0, checks = 0;
  const bills = {};
  for (const [name, c, want] of CASES) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    const wrong = [], starts = [c.start, T.addDays(c.start, 14)];
    const is = (where, got, expected) => { checks++; if (got !== expected) wrong.push(`${where}: ${got} for ${expected}`); };
    const reads = await T.play({ ...c, days: Object.keys(want) });
    // What Bills is expected to hold is the same as with an ordinary income deposit.
    bills[name.slice(0, 2)] = JSON.stringify(reads.map(read => read.bills));
    if (name.startsWith('1e') && bills['1a']) is('expected in Bills', bills['1a'], bills['1e']);
    for (const read of reads) starts.forEach((start, i) => {
      const expected = want[read.day][i];
      if (!expected) return;
      is(`${read.day}, period from ${start}, page`, text(read.pages[start]), expected);
      if (read.day >= T.addDays(start, 14)) for (const saver of ['refresh', 'timer']) is(`${read.day}, period from ${start}, saved by ${saver}`, kept(read[saver][start]), want[read.day][2] || expected);
    });
    if (wrong.length) failures++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.length ? '\n        ' + wrong.join('\n        ') : ''}`);
  }
  console.log(failures ? `\n${failures} cases FAILED` : `\nAll ${checks} checks passed`);
  process.exitCode = failures ? 1 : 0;
})();
