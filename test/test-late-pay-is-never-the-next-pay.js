'use strict';
/* Issue 2490: a main pay four to six days late was read as early pay for the NEXT payday, and the page kept its last picture until then.
 * A pay the ledger ties to a recurring item was still read so. Through the real refresh, on an invented household. From seven days late the
 * next period stays open until its payday; that is not looked at here.
 *
 * Hand arithmetic. Pay 2,400 every second Friday (Oct 2, Oct 16), second income 700 on the 21st, 7,500 in Bills and Weekly on Sep 18.
 *   Period Oct 2 to 15: mortgage 1,300, phone 70, internet 85, card minimums 25 + 20 + 15 = 60, Budget 450 + 120 + 90 + 80 + 50 = 790.
 *     2,400 - 1,300 - 155 - 60 - 790 = 95.
 *   Period Oct 16 to 29: 2,400 + 700 = 3,100; gym 45, minimums 12 + 10 + 60 = 82, Budget 790. 3,100 - 45 - 82 - 790 = 2,183.
 *   Period Sep 18 to Oct 1: 3,100; hydro 110, insurance 95, gym 45, minimums 82, Budget 790. 3,100 - 1,122 = 1,978.
 *     Without that second income its bank balance is 7,500 + 2,400 - 45 - 12 - 10 = 9,833 on Sep 24 and 25, less 60 is 9,773 on Sep 27; 700 more with it.
 *   In the bank: 7,500 + 2,400 + 700 - 332 = 10,268 on Oct 1, less the mortgage 8,968 on Oct 5. With the late pay 11,368 on Oct 6;
 *     less 25 it is 11,343 on Oct 8 and 9; less 20, 15 and 155 it is 11,153 on Oct 15. With the pay of Oct 16: 13,553.
 * `node test/test-late-pay-is-never-the-next-pay.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const second = require('./fixtures/budget-income-receipts').rules[2].eventId; // the id the second earner's own rule goes by
identity.rules.push({ eventId: second, transactionKind: 'transfer', counterpartExternalId: 'invented-pay-account', atlasAccountId: 'chequing-a',
  direction: 'credit', settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 4,
  salaryReceiptPayeePatterns: ['Invented Studio'] });
identity.rules.find(rule => rule.eventId === 'payroll').earlyPayrollNote = true;
identity.rules.push({ eventId: 'gym', payeePattern: 'Invented Gym Refund', lunchMoneyRecurringIds: ['7002'], atlasAccountId: 'chequing-a', direction: 'credit' });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const credit = (date, cents, payee, more) => ({ acct: 'chequing-a', date, cents: -cents, cat: 'Payroll', payee, from: at(date, 5), ...more });
const pay = (date, more) => credit(date, 240000, 'Invented Employer', more);
const LINK = { raw: { recurring_id: 7001 } }; // no rule names 7001; 7002 is the gym's
// The item lists the deposit itself, as Lunch Money does for a matched one. The late pay is the first row a case adds: 9000.
const listing = (id, date = '2026-10-06', expected = ['2026-10-02']) => [{ id, description: 'Invented item', status: 'reviewed', transaction_criteria: { granularity: 'week', quantity: 2, anchor_date: '2026-10-02',
  start_date: '2026-10-02', end_date: null, payee: null, amount: '-2400.0000', currency: 'cad', plaid_account_id: null, manual_account_id: null }, overrides: {},
  matches: { expected_occurrence_dates: expected, missing_transaction_dates: [], found_transactions: [{ date, transaction_id: 9000 }] },
  created_by: 1, created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', source: 'manual' }];
const without = (...dates) => e => e.econ?.t === 'income' && e.econ.id === 'payroll' && dates.some(date => e.econ.due === H.day(date));
const noClinic = e => e.econ?.t === 'income' && e.econ.id === 'clinic';
const OCT2 = without('2026-10-02'), OCT16 = without('2026-10-16');
// The second earner's own pay in place of the plain second income.
const secondPay = () => { const data = H.canonical(); data.plan.income[1].id = second; return data; };
// What a reading shows: [day of the picture, income, Surplus, in the bank, internet bill, main paydays settled]
const LATE = [], BEFORE = ['2026-10-05', 2400, 95, 8968, 'due', LATE];
const FIRST = ['2026-10-16', 3100, 2183, 13553, 'due', ['2026-10-16']];
const HELD = [['2026-10-05', BEFORE], ['2026-10-06', BEFORE]];
const arrives = (day, cash) => [['2026-10-05', BEFORE], [day, [day, 2400, 95, cash, 'due', LATE]], ['2026-10-15', ['2026-10-15', 2400, 95, 11153, 'paid', LATE]],
  ['2026-10-16', FIRST]];
const settled = (day, cash) => [[day, [day, 2400, 95, cash, 'due', ['2026-10-02']]], ['2026-10-15', ['2026-10-15', 2400, 95, 11153, 'paid', ['2026-10-02']]]];
const CASES = [
  ['main pay 4 days late', [pay('2026-10-06')], OCT2, arrives('2026-10-06', 11368)],
  ['main pay 6 days late', [pay('2026-10-08')], OCT2, arrives('2026-10-08', 11343)],
  ['main pay 4 days late, tied to a recurring item', [pay('2026-10-06', LINK)], OCT2, arrives('2026-10-06', 11368), H.canonical, listing(7001)],
  ['main pay 6 days late, tied to a recurring item', [pay('2026-10-08', LINK)], OCT2, arrives('2026-10-08', 11343), H.canonical, listing(7001, '2026-10-08')],
  ...[[], ['2026-10-06'], ['2026-10-16'], ['2026-10-02', '2026-10-16']].map(expected =>
    ['wrong occurrence ' + JSON.stringify(expected), [pay('2026-10-06', LINK)], OCT2, HELD, H.canonical, listing(7001, '2026-10-06', expected)]),
  ['main pay 4 days late, listed by a recurring item', [pay('2026-10-06')], OCT2, arrives('2026-10-06', 11368), H.canonical, listing(7001)],
  // A link that no item bears out, an item that is somebody else's, or not the one the deposit names, still holds the page.
  // The first is held by test-seaspan-pay-lm-matched.js too (two business days late, no list read).
  ['main pay 4 days late, a link no item lists', [pay('2026-10-06', LINK)], OCT2, HELD],
  ['main pay 4 days late, listed by the item of a bill', [pay('2026-10-06')], OCT2, HELD, H.canonical, listing(7002)],
  ['main pay 4 days late, two items that disagree', [pay('2026-10-06', LINK)], OCT2, HELD, H.canonical, listing(7003)],
  ['main pay 1 day late', [pay('2026-10-03')], OCT2, settled('2026-10-05', 11368)],
  ['main pay 3 days late, tied to a recurring item', [pay('2026-10-05', LINK)], OCT2, settled('2026-10-05', 11368)],
  // Really early, the payday before it settled: the picture of the day before stays until payday, as it did.
  ['early pay, the one before settled', [pay('2026-10-12', LINK)], OCT16,
    [['2026-10-09', ['2026-10-09', 2400, 95, 11343, 'due', ['2026-10-02']]], ['2026-10-12', ['2026-10-09', 2400, 95, 11343, 'due', ['2026-10-02']]]]],
  // Noted, it is the pay of Oct 16, received on Oct 15: 11,153 + 2,400 = 13,553.
  ['early pay with its note', [pay('2026-10-15', { notes: 'early pay for scheduled payday 2026-10-16' })], OCT16,
    [['2026-10-15', ['2026-10-15', 2400, 95, 13553, 'paid', ['2026-10-02', '2026-10-16']]], ['2026-10-16', ['2026-10-16', 3100, 2183, 13553, 'due', ['2026-10-02', '2026-10-16']]]]],
  // The note decides, even with Oct 2 still open: that pay has not come, so 95 - 2,400 = -2,305 and no income yet.
  ['a note that names the next payday', [pay('2026-10-06', { notes: 'early pay for scheduled payday 2026-10-16' })], OCT2,
    [['2026-10-05', BEFORE], ['2026-10-06', ['2026-10-06', null, -2305, 11368, 'due', ['2026-10-16']]]]],
  // The note beside a recurring item settles nothing, and it is no late pay either.
  ['a note that names the next payday, tied to a recurring item', [pay('2026-10-06', { ...LINK, notes: 'early pay for scheduled payday 2026-10-16' })], OCT2, HELD, H.canonical, listing(7001)],
  // The late pay came; a second deposit before Oct 16 may be the next one.
  ['a second deposit after the late one', [pay('2026-10-06', LINK), pay('2026-10-14', LINK)], without('2026-10-02', '2026-10-16'),
    [['2026-10-06', ['2026-10-06', 2400, 95, 11368, 'due', LATE]], ['2026-10-14', ['2026-10-06', 2400, 95, 11368, 'due', LATE]]], H.canonical, listing(7001)],
  ['the second earner 4 days late', [credit('2026-09-25', 70000, 'Invented Studio')], noClinic,
    [['2026-09-25', ['2026-09-25', 3100, 1978, 10533, 'due', LATE]]], secondPay],
  ['the second earner 6 days late', [credit('2026-09-27', 70000, 'Invented Studio')], noClinic,
    [['2026-09-27', ['2026-09-27', 3100, 1978, 10473, 'due', LATE]]], secondPay],
  ['the second income 3 days late', [credit('2026-09-24', 70000, 'Invented Clinic')], e => noClinic(e) && e.econ.due === H.day('2026-09-21'),
    [['2026-09-24', ['2026-09-24', 3100, 1978, 10533, 'due', LATE]]]],
];
async function main() {
  await driver.ready;
  let failed = 0;
  // The first reading of a process loads modules on the way and is dropped for it.
  await driver.session().refresh(H.canonical(), H.iso(at('2026-10-05', 9)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-10-05', 8)));
  for (const [name, list, drop, want, household = H.canonical, recurring = []] of CASES) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    const s = driver.session(), rows = rowsFor({ rows: () => list, drop }), got = [];
    for (const [day] of want) {
      const snap = { ...H.snapshot(rows, at(day, 12) - 600000), recurring: day < recurring[0]?.matches.found_transactions[0].date ? [] : recurring };
      const { data } = await s.refresh(household(), H.iso(at(day, 12)), snap), live = data.liveOverlay;
      const view = driver.advise(data).payPeriodViews.find(v => v.role === 'active'), summary = view.stackSummary;
      const bill = view.bills.find(row => row.id === 'internet');
      got.push([day, [live.retainedRefresh ? live.retainedRefresh.observedAt.slice(0, 10) : live.applied && live.operatingPlan === 'live' ? day : 'withheld',
        summary.income.total.amount, summary.surplus.amount, Math.round(driver.F.startingCashAmount(data.plan) * 100) / 100,
        bill && /paid/i.test(bill.status) ? 'paid' : 'due',
        data.plan.opening.representedEvents.filter(row => row.id === 'payroll' && row.date > '2026-09-30').map(row => row.date)]]);
    }
    const right = JSON.stringify(got) === JSON.stringify(want);
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  ${name}${right ? '' : '\n    got  ' + JSON.stringify(got) + '\n    want ' + JSON.stringify(want)}`);
  }
  assert.equal(failed, 0, failed + ' cases failed');
  console.log('ok: a pay four or six days late is not the next pay, and the page keeps up');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error.message); process.exit(1); });
