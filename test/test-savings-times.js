'use strict';
/* The provider's own two times per account say whether its balance holds the posted rows of the same read (balanceHoldsPosted,
 * provider-observe.js): read at or after the bank's last update, both full instants, neither after the fetch. Then a withdrawal of the
 * balance's day is in, with no earlier balance and with any number of rows. An earlier balance stands against it unless this one has moved
 * from it by exactly what the new rows say, a little more for interest aside: open, as when nothing is proved.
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
// This morning's reading already knew the day's row; `change` alters what it knew of the first row.
const knewAll = change => (data, account) => {
  account.morning = { value: account.value, date: DAY, rows: data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.atlasAccountId === 'savings').map(tx => [tx.coverageRef, tx.date, Math.round(tx.amount * 100)]) };
  if (change) change(account.morning.rows.find(([, date]) => date !== DAY));
};
// The newest earlier balance was read with every row up to `day` listed.
const listedTo = day => (data, account) => {
  account.earlier[0].rows = data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.atlasAccountId === 'savings' && tx.date <= day).map(tx => [tx.coverageRef, tx.date, Math.round(tx.amount * 100)]); };
const AWAY = amount => out(amount, { category: 'Transfer', payee: 'AB123 TFR-TO 9999999' });
const MOVED = [out(1200, { category: 'Transfer', payee: 'AB123 TFR-TO 9999999' }), out(-1200, { account: 'savings-dont-touch', category: 'Transfer', payee: 'AB123 TFR-FR 9999999' }), out(100, { account: 'savings-dont-touch' })];
// [name, world, third goal, does each account's time prove it]
const CASES = [
  ['read and update at the same instant', {}, 1300, YES],
  ['read an hour after the update', { times: { plaid_last_successful_update: DAY + 'T14:00:00Z' } }, 1300, YES],
  ['the same instant in another zone', { times: { plaid_last_successful_update: DAY + 'T17:00:00+02:00' } }, 1300, YES],
  ['read one second before the update', { times: { plaid_last_successful_update: DAY + 'T15:00:01Z' } }, null, NO],
  ['a later hour in another zone that is an earlier instant', { times: { balance_last_update: DAY + 'T16:00:00+02:00' } }, null, NO],
  // Within one millisecond the rest of the fraction decides.
  ['read a part of a millisecond before the update', { times: { balance_last_update: DAY + 'T15:00:00.123001Z', plaid_last_successful_update: DAY + 'T15:00:00.123999Z' } }, null, NO],
  ['read a part of a millisecond after it', { times: { balance_last_update: DAY + 'T15:00:00.123999Z', plaid_last_successful_update: DAY + 'T15:00:00.123001Z' } }, 1300, YES],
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
  // Without a row, up to 1.00 is interest, but always less than the smallest new withdrawal. 1.50 more than the rows say can be interest, or the 2.00
  // is missing and 0.50 went out without a row: nothing proves which.
  ['1.50 more than the rows say, beside a withdrawal of 2.00', { rows: [out(2)], earlier: [['2026-10-12', 5000.5]] }, null, YES],
  ['the same, and a row lists the 1.50', { rows: [out(2), out(-1.5, { payee: 'Interest' })], earlier: [['2026-10-12', 5000.5]] }, 1300, YES],
  ['2.00 are missing', { rows: [out(2)], earlier: [['2026-10-12', 5000]] }, null, YES],
  ['0.80 are missing', { rows: [out(0.8)], earlier: [['2026-10-12', 5000]] }, null, YES],
  ['11.67 more than the rows say, beside 400', { balance: 5011.67, earlier: [['2026-10-12', 5400]] }, null, YES],
  ['11.67 of interest, 400 is in and 10 missing', { balance: 5011.67, earlier: [['2026-10-12', 5400]], rows: [out(400), out(10)] }, null, YES],
  ['26 more than the rows say', { balance: 5026, earlier: [['2026-10-12', 5400]] }, null, YES],
  ['an earlier balance leaves room for one of two', { earlier: [['2026-10-12', 5400]], rows: [out(400), out(150)] }, null, YES],
  ['an earlier balance that nothing explains', { balance: 4950, earlier: [['2026-10-12', 5400]] }, null, YES],
  ['one of four hundred on Saturday or this one, and a balance before both', { earlier: [['2026-10-12', 5400], ['2026-10-08', 5400]], rows: [row('2026-10-10', 400), out(400)] }, null, YES],
  ['both fit when the balance before both says so', { earlier: [['2026-10-12', 5400], ['2026-10-08', 5800]], rows: [row('2026-10-10', 400), out(400)] }, 1300, YES],
  // 5,400 less 400 is 5,000, but nobody knows whether the 90 that is gone was in the 5,400.
  // A 90 it knew is gone from the list. 5,400 - 400 is 5,000: the 400 is in, whether the 90 was or not.
  ['a row it knew is gone', { earlier: [['2026-10-12', 5400]], change: (data, account) => { account.earlier[0].rows.push(['invented-gone', '2026-10-11', 9000]); } }, 1300, YES],
  ['a row it knew is gone, and the 400 is missing', { earlier: [['2026-10-12', 5000]], change: (data, account) => { account.earlier[0].rows.push(['invented-gone', '2026-10-11', 9000]); } }, null, YES],
  // A deposit of 400 it knew is gone from the list and the balance has not moved: 4,600 is there, so 900 and not 1,300.
  ['a deposit it knew is gone, no withdrawal since', { rows: [], earlier: [['2026-10-12', 5000]], change: (data, account) => { account.earlier[0].rows.push(['invented-gone', '2026-10-12', -40000]); } }, null, YES],
  ['the same, and the balance fell with it', { rows: [], balance: 4600, earlier: [['2026-10-12', 5000]], change: (data, account) => { account.earlier[0].rows.push(['invented-gone', '2026-10-12', -40000]); } }, 900, YES],
  // This morning's 50 is now a 30 and a 20: nothing has left since.
  ['a row it knew came apart in two', { balance: 4950, earlier: [['2026-10-12', 5000]], rows: [out(30), out(20)], change: (data, account) => { account.morning = { value: 4950, date: DAY, rows: [['invented-whole', DAY, 5000]] }; } }, 1250, YES],
  // A 50 it knew is a 450 now and the balance has not moved: 400 are missing.
  ['a row it knew has grown by 400', { rows: [out(450)], earlier: [['2026-10-12', 5050]], change: (data, account) => {
    account.morning = { value: 5000, date: DAY, rows: [[data.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.amount === 450).coverageRef, DAY, 5000]] }; } }, null, YES],
  // The same, and the 400 more has left: 5,000 - 400 = 4,600, less 3,700 is 900.
  ['a row it knew has grown by 400, and the balance with it', { balance: 4600, rows: [out(450)], earlier: [['2026-10-12', 5050]], change: (data, account) => {
    account.morning = { value: 5000, date: DAY, rows: [[data.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.amount === 450).coverageRef, DAY, 5000]] }; } }, 900, YES],
  // 5,400 - 400 = 5,000, so the 10 of nine days ago never left: 4,990 is there. 10 too much is not taken for interest.
  ['a 10 of nine days ago that never left', { rows: [row('2026-10-05', 10), out(400)], earlier: [['2026-10-04', 5400]] }, null, YES],
  // The balance of the 12th was read with the 400 paid in on the 13th listed: it may hold it, and then the 400 of the 14th is still to go.
  ['400 paid in after the date of the earlier balance, 400 out since', { rows: [row('2026-10-13', -400), out(400)], earlier: [['2026-10-12', 5000]], change: listedTo('2026-10-13') }, null, YES],
  // 5,400 without the 400 dated the 13th, 5,000 with it: the balance of the 11th held it already, so it is not to go again.
  ['a 400 taken two days before its date', { rows: [row('2026-10-13', 400)], earlier: [['2026-10-11', 5000], ['2026-10-10', 5400]], change: listedTo('2026-10-13') }, 1300, YES],
  // The same, and the 300 of the 14th never left.
  ['a 400 taken two days before its date, a new 300 missing', { rows: [row('2026-10-13', 400), out(300)], earlier: [['2026-10-11', 5000], ['2026-10-10', 5400]], change: listedTo('2026-10-13') }, null, YES],
  // Only the total counts, so any number of rows will do: 915 new.
  ['seven new withdrawals among twenty-five rows, the balance unmoved', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5000]] }, null, YES],
  ['the same seven, and the balance moved with them', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5915]] }, 1300, YES],
  ['the same seven, and the balance moved by another amount', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5300]] }, null, YES],
  ['six of the seven are in', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5815]] }, null, YES],
  ['1.00 of interest beside the seven', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5914]] }, 1300, YES],
  ['1.01 beside the seven', { rows: [...OLD, ...SEVEN], earlier: [['2026-10-12', 5913.99]] }, null, YES],
  ['two of 400, one in', { rows: [out(400), out(400)], earlier: [['2026-10-12', 5400]] }, null, YES],
  ['two of 400, both in', { rows: [out(400), out(400)], earlier: [['2026-10-12', 5800]] }, 1300, YES],
  // The 400 of the 12th may be missing from 5,400. If it went out only now, the new one is still to come: 900.
  ['a listed 400 may have gone out in place of the new one', { earlier: [['2026-10-12', 5400]], rows: [row('2026-10-12', 400), out(400)] }, null, YES],
  // The listed 400 went out in place of a new 420, 20 less than the rows say: 480 is there, not 900.
  ['a listed 400 went out in place of a new 420', { balance: 4600, earlier: [['2026-10-12', 5000]], rows: [row('2026-10-12', 400), out(420)] }, null, YES],
  ['the same with a 400 of six days ago', { balance: 4600, earlier: [['2026-10-09', 5000]], rows: [row('2026-10-08', 400), out(400)] }, null, YES],
  // The listed 200 went out and the 100 came in: the new 100 is still to go. Or the 100 went out and the deposit is to come.
  ['a listed 200, a new 100 and a deposit of 100', { balance: 4900, earlier: [['2026-10-12', 5000]], rows: [row('2026-10-12', 200), out(100), out(-100)] }, null, YES],
  // 95 less than the rows say: the listed 200 went out, the deposit and 5 of interest came in, and the new 100 is still to go.
  ['the same with 5 of interest', { balance: 4905, earlier: [['2026-10-12', 5000]], rows: [row('2026-10-12', 200), out(100), out(-100)] }, null, YES],
  // The balance of the 12th was read when the 400 of the 13th was listed already, and has not moved since.
  ['a 400 listed after the date of the earlier balance', { rows: [row('2026-10-13', 400)], earlier: [['2026-10-12', 5000]], change: listedTo('2026-10-13') }, null, YES],
  // The 400 of the 9th never leaves, the five after it do. Only the first balance did not know it.
  ['a 400 that is missing for five days', { balance: 4935, rows: [row('2026-10-09', 400), row('2026-10-10', 11), row('2026-10-11', 12), row('2026-10-12', 13), row('2026-10-13', 14), out(15)],
    earlier: [['2026-10-13', 4950], ['2026-10-12', 4964], ['2026-10-11', 4977], ['2026-10-10', 4989], ['2026-10-08', 5000]] }, null, YES],
  // Thirty withdrawals of 101.07 to 130.07 are 3,467.10 together, and all are in. A listed 400 leaves too many ways to try: open.
  ['thirty at once', { earlier: [['2026-10-12', 8467.1]], rows: Array.from({ length: 30 }, (_, i) => out(101.07 + i)) }, 1300, YES],
  ['thirty at once beside a listed 400', { earlier: [['2026-10-12', 8467.1]], rows: [row('2026-10-12', 400), ...Array.from({ length: 30 }, (_, i) => out(101.07 + i))] }, null, YES],
  ['300 listed then, 400 is in', { earlier: [['2026-10-12', 5400]], rows: [row('2026-10-12', 300), out(400)] }, 1300, YES],
  // 5,900 - 500 - 400 is 5,000: the listed 500 went out late and the 400 is in.
  ['a listed 500 went out late', { earlier: [['2026-10-12', 5900]], rows: [row('2026-10-12', 500), out(400)] }, 1300, YES],
  // With a listed 900 beside it, 5,900 - 900 is 5,000 too: then the 400 is missing.
  ['a listed 500 or a listed 900 went out late', { earlier: [['2026-10-12', 5900]], rows: [row('2026-10-12', 500), row('2026-10-12', 900), out(400)] }, null, YES],
  // From proved to proved: 5,560 - 60 on the 13th, 5,500 - 500 on the 14th.
  ['a balance in between that moved as its rows say', { earlier: [['2026-10-13', 5500], ['2026-10-09', 5560]], rows: [row('2026-10-13', 60), out(500)] }, 1300, YES],
  ['a fee of 10 without a row, 5 are missing', { balance: 4990, earlier: [['2026-10-12', 5000]], rows: [out(5)] }, null, YES],
  ['500 paid in and 400 withdrawn, the balance unmoved', { earlier: [['2026-10-12', 5000]], rows: [out(-500), out(400)] }, null, YES],
  // A transfer whose other side is not listed: 4,500 has left, the balance does not say so.
  ['a transfer of 4,500 without its other side, missing', { earlier: [['2026-10-12', 5000]], rows: [AWAY(4500)] }, null, YES],
  ['the same beside one of 100 that is in', { earlier: [['2026-10-12', 5100]], rows: [AWAY(4500), AWAY(100)] }, null, YES],
  ['the same transfer, and it is in', { earlier: [['2026-10-12', 9500]], rows: [AWAY(4500)] }, 1300, YES],
  // 5,100 less 100 is 5,000: the deposit is still to come, so 5,000 is less than there is.
  ['a deposit of 400 that is not in yet', { rows: [out(100), out(-400)], earlier: [['2026-10-12', 5100]] }, 1300, YES],
  ['50 gone that no row explains', { balance: 4950, earlier: [['2026-10-12', 5400]] }, null, YES],
  // The balance of the 12th already lacked the day's 60: compared with the 9th it is right.
  ['60 the bank took off before it was listed', { rows: [out(60)], earlier: [['2026-10-12', 5000], ['2026-10-09', 5060]] }, 1300, YES],
  // No withdrawal on the balance's own day.
  ['400 the day before that is missing', { rows: [row('2026-10-13', 400)], earlier: [['2026-10-12', 5000]] }, null, YES],
  ['400 the day before that is in', { rows: [row('2026-10-13', 400)], earlier: [['2026-10-12', 5400]] }, 1300, YES],
  // A reading of the same morning that did not know the 400 yet.
  ['400 after the morning\'s reading, the balance unmoved', { change: (data, account) => { account.morning = { value: 5000, date: DAY, rows: [] }; } }, null, YES],
  ['400 after the morning\'s reading, and it is in', { change: (data, account) => { account.morning = { value: 5400, date: DAY, rows: [] }; } }, 1300, YES],
  // A group of 400 without rows of its own cannot be placed.
  ['a group without its rows', { rows: [out(400, {}, { is_group: true, plaid_metadata: null })] }, null, NO],
  ['a group of the day after the balance without its rows', { asOf: '2026-10-15', rows: [row('2026-10-15', 400, {}, { is_group: true })] }, null, YES],
  // The next day's balance holds it, as any row of an earlier day.
  ['a group of the day before without its rows', { rows: [row('2026-10-13', 400, {}, { is_group: true })] }, 1300, YES],
  // 1,200 moved from the first account to the second, then 100 withdrawn there: 3,800 + 1,100. The first read before it still says 5,000.
  ['1,200 between the two accounts, only one of them read since', { second: 1100, times: { plaid_last_successful_update: DAY + 'T16:00:00Z' }, rows: MOVED }, null, NO],
  ['1,200 between the two accounts, both read since', { balance: 3800, second: 1100, rows: MOVED }, 1200, YES],
  ['new rows that cancel out', { rows: [...OLD, out(500), out(-500)], earlier: [['2026-10-12', 5000]] }, 1300, YES],
  ['the same amount and no new row', { rows: [...OLD, out(400)], change: knewAll() }, 1300, YES],
  ['no new row, one had another amount then', { rows: [...OLD, out(400)], change: knewAll(row => { row[2] += 500; }) }, 1300, YES],
  // The row is older than a balance can lag, and the day's own 400 was known: nothing new to be missing.
  ['no new row, one had another reference then', { rows: [...OLD, out(400)], change: knewAll(row => { row[0] = 'invented-old-reference'; }) }, 1300, YES],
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
