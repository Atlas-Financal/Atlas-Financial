'use strict';
/* #2509: the second pay that comes late, in parts or never, read day by day through the real refresh, the page and both savers.
 * The rules (waiting, saving and the unknown sender: owner, 2026-12-24, #821 8046269845; the planned payday and the tenth: tech lead, #2509
 * 8019363974 and 8049339956): the planned payday decides the
 * period, also when the pay lands the evening before. Three business days, January 1 being none, to wait. A proven deposit within a
 * tenth of the plan is the whole pay. Parts count once each, and only what is not proven stays planned. Pay later than the wait counts
 * once, where it lands. Moving it to Bills adds nothing. After the wait the missing pay, or the missing rest, leaves income and Surplus
 * and the period is saved with what is there. An amount within 5 dollars of the plan is the pay whoever sent it (owner, 2026-11-18, #821
 * 6967081727), the payer's own first; two of them are a doubt, as before. Further off, an unknown sender proves nothing: no save while the
 * wait runs, then saved without it. A move to Savings closes nothing while the pay can still come. Everything invented.
 *
 * Hand arithmetic. Main pay 1,000 a period. Groceries: planned 400, 150 spent in the first period, nothing in the second.
 *   While a period runs, the Budget takes the larger of planned and spent, 400. Once it is over it takes what was spent.
 *   Second pay S: first period 1,000 + S - 400 running, 1,000 + S - 150 finished. Second period 1,000 - 400 = 600, finished 1,000.
 *   S = 700: 1,300 and 1,550. 640: 1,240 and 1,490. 300: 900 and 1,150. None: 600 and 850. 640 in parts: 1,490.
 *   100: 950 finished. 200 + 150: 1,200. 440 + 100: 1,390. 640 + 200: 1,690, but saved at 1,490 on the first, which is within the tenth.
 *   1,500 planned (rule 10, parts into more than one account): 1,100 + 400 = 1,500, so 2,100 running and 2,350 finished. 1,100 + 340: 1,000 + 1,440
 *   - 150 = 2,290 after the wait, and 700 + 400: 1,000 + 1,100 - 150 = 1,950. 1,500 and a further 400: 1,000 + 1,900 = 2,900, so 2,500 and 2,750.
 *   An expense of 698 repaid by the employer is other income where it lands, never the pay: beside the plan or the pay of 700 it is 1,000 + 700 +
 *   698 - 400 = 1,998 running and 2,248 finished; without a pay 1,548; in the second period 1,000 + 698 - 400 = 1,298, finished 1,698. Of 90:
 *   1,390 and 1,640 beside the pay, 940 without one. Of 400 without a pay: 1,700 while the plan stands, then 1,250.
 *   700 paid and taken back: the 700 out is spent beside the 150, 850 in all, more than 400: 1,700 - 850 = 850 both times.
 *   700 in the second period: 1,300 and 1,700. 640 there: 1,240 and 1,640. 100 there: 700 and 1,100.
 * `node test/test-second-pay-late-or-in-parts.js [part of a name]` */
const T = require('./lib/second-pay-timeline');
const { pay, atSource, stranger, moved, shop, row, addDays, WHO } = T;

const OCT = { start: '2026-10-09', payday: '2026-10-16', plan: 700 }, YEAR = { start: '2026-12-18', payday: '2026-12-31', plan: 700 };
const JAN = { start: '2027-01-01', payday: '2027-01-15', plan: 700, spent: [] };
const PARTS = { plan: 300 }, SPLIT = { start: '2026-12-18', payday: '2026-12-31', plan: 1500, reserve: true }; // Savings is a reserve account
const repaid = (date, amount, account = 'bills') => row(account, date, -amount, 'Invented studio expenses', 'Payroll'); // the same employer, another word
const own = (account, date, amount) => row(account, date, -amount, WHO, 'Payroll'); // the payer, straight into another own account
const WAIT = 'waits'; // no save yet
// Per day: [first period on the page, saved by refresh, saved by timer, second period on the page, saved by refresh, saved by timer]
const run = (one, two = 600) => [one, WAIT, WAIT, two, WAIT, WAIT];
const over = (one, two) => [one, one, one, two, WAIT, WAIT], done = (one, two) => [one, one, one, two, two, two];
const open = (one, two = 600) => run(one, two); // over, and still waiting for a pay: no save

const CASES = [
  // 0. The plain case: the whole pay on its payday. Saved on the first day after the period, as before this rule.
  ['the whole pay on payday, into Bills', { ...OCT, rows: [pay('2026-10-16', 700)] },
    { '2026-10-15': run(1300), '2026-10-16': run(1300), '2026-10-22': run(1300), '2026-10-23': over(1550, 600), '2026-11-06': done(1550, 1000) }],
  ['the whole pay on payday, over the year-end', { ...YEAR, rows: [pay('2026-12-31', 700)] },
    { '2026-12-31': run(1300), '2027-01-01': over(1550, 600), '2027-01-07': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  ['the whole pay on payday, into the pay account and on to Bills', { ...YEAR, rows: [atSource('2026-12-31', 700), ...moved('2027-01-02', 700)] },
    { '2026-12-31': run(1300), '2027-01-01': over(1550, 600), '2027-01-04': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  ['the whole pay on a payday that opens a period', { ...JAN, rows: [pay('2027-01-15', 700)] },
    { '2027-01-14': run(600, 1300), '2027-01-15': over(1000, 1300), '2027-01-29': done(1000, 1700) }],
  // 1. Parts.
  ['two parts in one period', { ...OCT, ...PARTS, rows: [pay('2026-10-16', 200), pay('2026-10-20', 100)] },
    { '2026-10-16': run(900), '2026-10-20': run(900), '2026-10-23': over(1150, 600), '2026-11-06': done(1150, 1000) }],
  ['the second part after the year-end', { ...YEAR, ...PARTS, rows: [pay('2026-12-31', 200), pay('2027-01-05', 100)] },
    { '2026-12-31': run(900), '2027-01-01': open(900), '2027-01-04': open(900), '2027-01-05': over(1150, 600), '2027-01-15': done(1150, 1000) }],
  ['parts in the pay account, moved one by one', { ...YEAR, ...PARTS, rows: [atSource('2026-12-31', 200), atSource('2027-01-04', 100),
    ...moved('2027-01-05', 200, 'QX731'), ...moved('2027-01-05', 100, 'QX732')] },
    { '2027-01-01': open(900), '2027-01-04': over(1150, 600), '2027-01-05': over(1150, 600), '2027-01-15': done(1150, 1000) }],
  ['parts in the pay account, moved together', { ...YEAR, ...PARTS, rows: [atSource('2026-12-31', 200), atSource('2027-01-04', 100), ...moved('2027-01-05', 300)] },
    { '2027-01-01': open(900), '2027-01-04': over(1150, 600), '2027-01-05': over(1150, 600), '2027-01-15': done(1150, 1000) }],
  ['one part moved, the other stays in the pay account', { ...YEAR, ...PARTS, rows: [atSource('2026-12-31', 200), ...moved('2027-01-02', 200), atSource('2027-01-04', 100)] },
    { '2027-01-04': over(1150, 600), '2027-01-07': over(1150, 600), '2027-01-15': done(1150, 1000) }],
  // The rest of the plan, 60, stays planned while the wait runs. Then the period is saved with 640.
  ['parts just under the plan, 440 and 200 of 700', { ...YEAR, rows: [pay('2026-12-31', 440), pay('2027-01-04', 200)] },
    { '2026-12-31': run(1300), '2027-01-01': open(1300), '2027-01-06': open(1300), '2027-01-07': over(1490, 600), '2027-01-15': done(1490, 1000) }],
  ['parts well under the plan, still in the pay account', { ...YEAR, rows: [atSource('2026-12-31', 200), atSource('2027-01-04', 150)] },
    { '2027-01-06': open(1300), '2027-01-07': over(1200, 600), '2027-01-15': done(1200, 1000) }],
  ['one part in Bills, one in the pay account', { ...YEAR, rows: [pay('2026-12-31', 440), atSource('2027-01-04', 100)] },
    { '2027-01-06': open(1300), '2027-01-07': over(1390, 600), '2027-01-15': done(1390, 1000) }],
  ['a small first part and nothing after it', { ...YEAR, ...PARTS, rows: [pay('2026-12-31', 100)] },
    { '2027-01-06': open(900), '2027-01-07': over(950, 600), '2027-01-15': done(950, 1000) }],
  ['a small first part in the pay account and nothing after it', { ...YEAR, ...PARTS, rows: [atSource('2026-12-31', 100)] },
    { '2027-01-06': open(900), '2027-01-07': over(950, 600), '2027-01-15': done(950, 1000) }],
  // The bank gives Bills no link between a pending row and the posted one.
  ['a part pending, then posted without a link', { ...YEAR, ...PARTS, rows: [pay('2026-12-31', 200), pay('2027-01-04', 100, { pending: true, gone: '2027-01-06' }),
    pay('2027-01-04', 100, { seen: '2027-01-06' })], read: ['07', '08', '09', '10', '11', '12', '13'].map(day => '2027-01-' + day) }, // so the save waits out its days (#2781)
    { '2027-01-04': open(900), '2027-01-06': over(1150, 600), '2027-01-15': done(1150, 1000) }],
  // The wait is over: a first part of more than half is the pay, as it was for a single deposit. 1,000 + 200 - 150 = 1,050.
  ['a first part and nothing after it', { ...YEAR, ...PARTS, rows: [pay('2026-12-31', 200)] },
    { '2027-01-01': open(900), '2027-01-06': open(900), '2027-01-07': over(1050, 600), '2027-01-15': done(1050, 1000) }],
  ['the rest after the wait, in the pay account', { ...YEAR, ...PARTS, rows: [atSource('2026-12-31', 200), atSource('2027-01-07', 100)] },
    { '2027-01-06': open(900), '2027-01-07': over(1050, 700), '2027-01-15': done(1050, 1100) }],
  // Parts into more than one own account (#2621, 8129374657): the plan never stands beside a part that is already there.
  ['1,100 into Bills and 400 straight into Savings', { ...SPLIT, rows: [pay('2026-12-31', 1100), own('savings', '2026-12-31', 400)] },
    { '2026-12-31': run(2100), '2027-01-01': over(2350, 600), '2027-01-07': over(2350, 600), '2027-01-15': done(2350, 1000) }],
  ['1,100 into Bills and 400 into Weekly, moved to Bills later', { ...SPLIT, rows: [pay('2026-12-31', 1100), own('weekly', '2026-12-31', 400),
    row('weekly', '2027-01-02', 400, 'QX741 TFR-TO', 'Transfer'), row('bills', '2027-01-02', -400, 'QX741 TFR-FR', 'Transfer')] },
    { '2026-12-31': run(2100), '2027-01-01': over(2350, 600), '2027-01-04': over(2350, 600), '2027-01-15': done(2350, 1000) }],
  ['the part in Savings a business day later', { ...SPLIT, rows: [pay('2026-12-31', 1100), own('savings', '2027-01-04', 400)] },
    { '2026-12-31': run(2100), '2027-01-01': open(2100), '2027-01-04': over(2350, 600), '2027-01-15': done(2350, 1000) }],
  ['the part in Savings first', { ...SPLIT, rows: [own('savings', '2026-12-31', 400), pay('2027-01-04', 1100)] },
    { '2026-12-31': run(2100), '2027-01-01': open(2100), '2027-01-04': over(2350, 600), '2027-01-15': done(2350, 1000) }],
  ['1,100 into the pay account, moved on later, and 400 into Savings', { ...SPLIT, rows: [atSource('2026-12-31', 1100), ...moved('2027-01-02', 1100), own('savings', '2026-12-31', 400)] },
    { '2026-12-31': run(2100), '2027-01-01': over(2350, 600), '2027-01-04': over(2350, 600), '2027-01-15': done(2350, 1000) }],
  ['1,100 into Bills and 400 into the pay account, moved on later', { ...SPLIT, rows: [pay('2026-12-31', 1100), atSource('2026-12-31', 400), ...moved('2027-01-04', 400)] },
    { '2026-12-31': run(2100), '2027-01-01': over(2350, 600), '2027-01-04': over(2350, 600), '2027-01-15': done(2350, 1000) }],
  ['the whole pay straight into Savings', { ...SPLIT, rows: [own('savings', '2026-12-31', 1500)] },
    { '2026-12-31': run(2100), '2027-01-01': over(2350, 600), '2027-01-15': done(2350, 1000) }],
  ['1,100 into Bills and 340 into Savings, nothing more', { ...SPLIT, rows: [pay('2026-12-31', 1100), own('savings', '2026-12-31', 340)] },
    { '2026-12-31': run(2100), '2027-01-06': open(2100), '2027-01-07': over(2290, 600), '2027-01-15': done(2290, 1000) }],
  ['700 into Bills and 400 into Savings, nothing more', { ...SPLIT, rows: [pay('2026-12-31', 700), own('savings', '2026-12-31', 400)] },
    { '2026-12-31': run(2100), '2027-01-06': open(2100), '2027-01-07': over(1950, 600), '2027-01-15': done(1950, 1000) }],
  ['as it was: the whole pay into Bills and a further 400 into Savings', { ...SPLIT, rows: [pay('2026-12-31', 1500), own('savings', '2026-12-31', 400)] },
    { '2026-12-31': run(2500), '2027-01-01': over(2750, 600), '2027-01-15': done(2750, 1000) }],
  // 2. Within a tenth.
  ['640 for 700', { ...OCT, rows: [pay('2026-10-16', 640)] }, { '2026-10-16': run(1240), '2026-10-23': over(1490, 600), '2026-11-06': done(1490, 1000) }],
  ['640 for 700 after the year-end', { ...YEAR, rows: [pay('2027-01-04', 640)] },
    { '2027-01-01': open(1300), '2027-01-04': over(1490, 600), '2027-01-15': done(1490, 1000) }],
  ['exactly nine tenths', { ...YEAR, rows: [pay('2026-12-31', 630)] }, { '2026-12-31': run(1230), '2027-01-01': over(1480, 600) }],
  // The planned payday decides the period.
  ['after the year-end, into the pay account and on to Bills', { ...YEAR, rows: [atSource('2027-01-04', 700), ...moved('2027-01-05', 700)] },
    { '2027-01-01': open(1300), '2027-01-04': over(1550, 600), '2027-01-05': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  ['the third business day is January 6', { ...YEAR, rows: [pay('2027-01-06', 700)] },
    { '2027-01-05': open(1300), '2027-01-06': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  ['the evening before, into Bills', { ...JAN, rows: [pay('2027-01-14', 700)] },
    { '2027-01-13': run(600, 1300), '2027-01-14': run(600, 1300), '2027-01-15': over(1000, 1300), '2027-01-29': done(1000, 1700) }],
  ['the evening before, moved the same evening', { ...JAN, rows: [atSource('2027-01-14', 640), ...moved('2027-01-14', 640)] },
    { '2027-01-14': run(600, 1240), '2027-01-15': over(1000, 1240), '2027-01-29': done(1000, 1640) }],
  // 5. Later than the wait.
  ['late, in its own period, moved in the next', { ...OCT, rows: [atSource('2026-10-22', 700), ...moved('2026-10-24', 700)] },
    { '2026-10-21': run(1300), '2026-10-22': run(1300), '2026-10-23': over(1550, 600), '2026-10-26': over(1550, 600), '2026-11-06': done(1550, 1000) }],
  ['late, in its own period, into Bills', { ...OCT, rows: [pay('2026-10-22', 700)] }, { '2026-10-22': run(1300), '2026-10-23': over(1550, 600), '2026-11-06': done(1550, 1000) }],
  // The period of the payday is saved without it, the one it lands in has it once, before and after the move.
  ['late, in the next period, into the pay account', { ...YEAR, rows: [atSource('2027-01-07', 700), ...moved('2027-01-08', 700)] },
    { '2027-01-06': open(1300), '2027-01-07': over(850, 1300), '2027-01-08': over(850, 1300), '2027-01-15': done(850, 1700) }],
  ['late, in the next period, into Bills', { ...YEAR, rows: [pay('2027-01-08', 700)] },
    { '2027-01-07': over(850, 600), '2027-01-08': over(850, 1300), '2027-01-15': done(850, 1700) }],
  ['late, a period later', { ...OCT, rows: [atSource('2026-10-26', 700), ...moved('2026-10-28', 700)] },
    { '2026-10-23': over(850, 600), '2026-10-26': over(850, 1300), '2026-10-28': over(850, 1300), '2026-11-06': done(850, 1700) }],
  ['the first part in time, the rest late in the same period', { ...OCT, rows: [pay('2026-10-16', 200), pay('2026-10-22', 500)] },
    { '2026-10-21': run(1300), '2026-10-22': run(1300), '2026-10-23': over(1550, 600) }],
  ['as it was: another whole pay a week after a paid payday may be the next one early', { ...YEAR, rows: [atSource('2026-12-31', 700), atSource('2027-01-07', 700)] },
    { '2027-01-01': over(1550, 600), '2027-01-07': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  // 3. Never.
  ['no second pay at all', { ...OCT, rows: [] }, { '2026-10-21': run(1300), '2026-10-22': run(600), '2026-10-23': over(850, 600), '2026-11-06': done(850, 1000) }],
  ['no second pay at all, over the year-end', { ...YEAR, rows: [] },
    { '2026-12-31': run(1300), '2027-01-01': open(1300), '2027-01-06': open(1300), '2027-01-07': over(850, 600), '2027-01-15': done(850, 1000) }],
  // The move to Savings after payday is the finished period's Surplus: 300.
  ['a move to Savings while the pay can still come', { ...YEAR, rows: [row('bills', '2027-01-01', 300, 'QX735 TFR-TO', 'Transfer'), row('savings', '2027-01-01', -300, 'QX735 TFR-FR', 'Transfer')] },
    { '2027-01-01': [300, WAIT, WAIT, 600, WAIT, WAIT], '2027-01-06': [300, WAIT, WAIT, 600, WAIT, WAIT], '2027-01-07': over(300, 600) }],
  // 4. From somebody else. Within 5 dollars and three business days it is the pay, with its planned payday.
  ['700 from somebody else', { ...OCT, rows: [stranger('2026-10-16', 700)] },
    { '2026-10-16': run(1300), '2026-10-22': run(1300), '2026-10-23': over(1550, 600), '2026-11-06': done(1550, 1000) }],
  ['700 from somebody else on December 31', { ...YEAR, rows: [stranger('2026-12-31', 700)] },
    { '2026-12-31': run(1300), '2027-01-01': over(1550, 600), '2027-01-07': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  ['700 from somebody else on January 4', { ...YEAR, rows: [stranger('2027-01-04', 700)] },
    { '2027-01-01': open(1300), '2027-01-04': over(1550, 600), '2027-01-07': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  ['700 from somebody else on January 6, the last day of the wait', { ...YEAR, rows: [stranger('2027-01-06', 700)] },
    { '2027-01-04': open(1300), '2027-01-06': over(1550, 600), '2027-01-15': done(1550, 1000) }],
  // Further off than 5 dollars: listed, no save on it while the wait runs, and then saved without it.
  ...[694, 640, 650].map(amount => [amount + ' from somebody else', { ...YEAR, rows: [stranger('2026-12-31', amount)] },
    { '2027-01-01': open(1300), '2027-01-06': open(1300), '2027-01-07': over(850, 600), '2027-01-15': done(850, 1000) }]),
  // After the wait the first period is saved without it. The next one waits: it may be the next pay early, as it was.
  ['700 from somebody else, after the wait', { ...YEAR, rows: [stranger('2027-01-08', 700)] },
    { '2027-01-07': over(850, 600), '2027-01-08': over(850, 600), '2027-01-15': [850, 850, 850, 600, WAIT, WAIT] }],
  ['as it was: two amounts from somebody else compete', { ...YEAR, rows: [stranger('2026-12-31', 700), stranger('2026-12-31', 702)] },
    { '2027-01-01': open(1300), '2027-01-07': open(1300), '2027-01-15': [1300, 'saved without', WAIT, 1000, 1000, 1000] }],
  // Saved on January 1 with the stranger's 700 as the pay. The payer's own 700 then takes its place on the page, and the saved figure stays.
  ['700 from somebody else, then the pay in time', { ...YEAR, rows: [stranger('2026-12-31', 700), pay('2027-01-04', 700)] },
    { '2027-01-01': over(1550, 600), '2027-01-04': [2250, 1550, 1550, 600, WAIT, WAIT], '2027-01-15': [2250, 1550, 1550, 1000, 1000, 1000] }],
  ['700 from somebody else, then the pay late', { ...YEAR, rows: [stranger('2026-12-31', 700), pay('2027-01-08', 700)] },
    { '2027-01-01': over(1550, 600), '2027-01-08': over(1550, 1300), '2027-01-15': done(1550, 1700) }],
  // An expense the employer repays is never the pay (owner, 2026-11-18, #821 6967081727), however close its amount and day.
  ['698 repaid after the year-end, no pay', { ...YEAR, rows: [repaid('2027-01-04', 698)] },
    { '2027-01-01': open(1300), '2027-01-04': open(1300, 1298), '2027-01-07': over(850, 1298), '2027-01-15': done(850, 1698) }],
  ['698 repaid, then the pay after the year-end', { ...YEAR, rows: [repaid('2026-12-30', 698), pay('2027-01-04', 700)] },
    { '2026-12-31': run(1998), '2027-01-01': open(1998), '2027-01-04': over(2248, 600), '2027-01-15': done(2248, 1000) }],
  ['698 repaid and the pay on the same day', { ...YEAR, rows: [repaid('2026-12-31', 698), pay('2026-12-31', 700)] },
    { '2026-12-31': run(1998), '2027-01-01': over(2248, 600), '2027-01-15': done(2248, 1000) }],
  ['698 repaid beside an unknown sender\'s 700', { ...YEAR, rows: [repaid('2026-12-31', 698), stranger('2026-12-31', 700)] },
    { '2026-12-31': run(1998), '2027-01-01': over(2248, 600), '2027-01-15': done(2248, 1000) }],
  ['698 repaid on payday, no pay', { ...YEAR, rows: [repaid('2026-12-31', 698)] },
    { '2026-12-31': run(1998), '2027-01-01': open(1998), '2027-01-06': open(1998), '2027-01-07': over(1548, 600), '2027-01-15': done(1548, 1000) }],
  ['698 repaid after the wait, no pay', { ...YEAR, rows: [repaid('2027-01-08', 698)] },
    { '2027-01-07': over(850, 600), '2027-01-08': over(850, 1298), '2027-01-15': done(850, 1698) }],
  ['698 repaid into Savings, no pay', { ...YEAR, reserve: true, rows: [repaid('2027-01-04', 698, 'savings')] },
    { '2027-01-04': open(1300, 1298), '2027-01-07': over(850, 1298), '2027-01-15': done(850, 1698) }],
  ['400 repaid, no pay', { ...YEAR, rows: [repaid('2026-12-30', 400)] }, { '2026-12-31': run(1700), '2027-01-07': over(1250, 600), '2027-01-15': done(1250, 1000) }],
  ['as it was: 90 repaid beside the pay', { ...YEAR, rows: [repaid('2026-12-30', 90), pay('2026-12-31', 700)] },
    { '2026-12-31': run(1390), '2027-01-01': over(1640, 600), '2027-01-15': done(1640, 1000) }],
  ['90 repaid, no pay', { ...YEAR, rows: [repaid('2026-12-30', 90)] }, { '2026-12-31': run(1390), '2027-01-07': over(940, 600) }],
  // The ledger files the gift as income, so beside the payer's own pay it is Other income: 1,000 + 700 + 700 - 150 = 2,250.
  ['a gift as large as the pay, beside the pay', { ...YEAR, rows: [stranger('2026-12-31', 700), pay('2026-12-31', 700)] },
    { '2026-12-31': run(1300), '2027-01-01': over(2250, 600), '2027-01-15': done(2250, 1000) }],
  ['as it was: a bonus with the pay', { ...OCT, rows: [pay('2026-10-16', 700), pay('2026-10-16', 300)] }, { '2026-10-16': run(1600), '2026-10-23': over(1850, 600) }],
  ['as it was: the whole pay taken back', { ...OCT, rows: [pay('2026-10-16', 700), row('bills', '2026-10-20', 700, WHO, 'Payroll')] }, { '2026-10-22': run(850), '2026-10-23': over(850, 600) }],
];

(async () => {
  let failed = 0, checks = 0, played = 0;
  for (const [name, spec, want] of require('./lib/case-share').share(CASES)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    const wrong = [], { start, spent = [shop(addDays(start, 3), 150)] } = spec, next = addDays(start, 14), until = Object.keys(want).sort().at(-1);
    const ends = [addDays(start, 13), addDays(next, 13)].filter(day => day < until);
    for (const day of await T.play({ ...spec, rows: [...spent, ...spec.rows], days: [addDays(start, 4), ...ends, ...(spec.read || []), ...Object.keys(want)] })) { // one earlier reading, and one of each last day, as the app has
      if (!want[day.day]) continue;
      const save = record => (record ? record.surplus ?? 'saved without' : WAIT);
      const got = [start, next].flatMap(p => [day.pages[p]?.surplus ?? 'none', save(day.refresh[p]), save(day.timer[p])]);
      if (day.asOf !== day.day) wrong.push(`${day.day}: the page is on ${day.asOf}`);
      want[day.day].forEach((figure, i) => { checks++; if (got[i] !== figure) wrong.push(`${day.day}, ${i < 3 ? 'first' : 'second'} period, ${
        ['page', 'saved by refresh', 'saved by timer'][i % 3]}: ${got[i]}, by hand ${figure}`); });
    }
    played++;
    if (wrong.length) failed++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.map(line => '\n          ' + line).join('')}`);
  }
  console.log(failed ? `\n${failed} of ${played} cases FAILED` : `\nAll ${checks} figures in ${played} cases passed`);
  process.exit(failed ? 1 : 0);
})();
