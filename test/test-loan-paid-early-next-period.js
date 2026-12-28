'use strict';
/* #2619: a mortgage or loan payment made in the pay period before the one it is due in. It counts once, in the period it is due (OD-020), when Lunch
 * Money itself pairs the payment with that due date (its recurring item, OD-016) and the bill's rule follows that pairing (settlementFrom).
 * A note or link alone names the loan, not the month: on the day the money leaves, the next payment made early and an extra payment on top look
 * the same. So without the pairing the payment comes off where it left and the next one stays planned; for an extra payment that is right.
 * Through the real refresh and both savers, in the invented household of test/lib/refresh-household. By hand:
 *   Oct 16 to 29: pay 2,400 + 700, gym 45, minimums 12 + 10 + 60, groceries 800 (Budget 790): 3,100 - 45 - 82 - 800 = 2,173.
 *   Oct 30 to Nov 12: pay 2,400, bills 110 + 95, loan 1,300 due Nov 3, minimums 60: 2,400 - 205 - 1,300 - 60 - Budget 790 = 45 while it runs;
 *   finished, nothing bought and 110 more than its minimum sent to one card: 2,400 - 205 - 1,300 - 60 - 110 = 725.
 *   An extra 1,300 that left on Oct 28: 2,173 - 1,300 = 873, and the second period the same.
 * `node test/test-loan-paid-early-next-period.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const ITEM = 7002, NOTE = 'bill paid: Invented mortgage', FIRST = '2026-10-16', NEXT = '2026-10-30', DUE = '2026-11-03';
const rule = identity.rules.find(row => row.eventId === 'mortgage-pay');
Object.assign(rule, { lunchMoneyRecurringIds: [String(ITEM)], settlementFrom: 'lunchmoney-matched-occurrences' });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

const PERIODS = [{ start: FIRST, end: '2026-10-29' }, { start: NEXT, end: '2026-11-12' }], DAYS = ['2026-10-29', '2026-10-30', '2026-11-04', '2026-11-13'];
const loan = (date, more) => ({ acct: 'chequing-a', date, cents: 130000, cat: 'Mortgage', payee: 'Invented Lender', from: at(date, 8), ...more });
const linked = { raw: { recurring_id: ITEM } }, noted = { notes: NOTE };

// What Lunch Money answers for the item on that day, for the dates Atlas asks: from the opening to 31 days ahead. `pairs`: posted row id -> due date.
function item(day, pairs, rows) {
  const last = H.dstr(H.day(day) + 31), due = ['2026-10-03', DUE, '2026-12-03'].filter(date => date <= last);
  const found = rows.filter(row => pairs[row.id] && !row.pending && row.from <= at(day, 11) && !(row.until <= at(day, 11)));
  return { id: ITEM, description: 'Invented loan', status: 'reviewed', overrides: {}, created_by: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', source: 'manual',
    transaction_criteria: { start_date: '2026-01-03', end_date: null, granularity: 'month', quantity: 1, anchor_date: '2026-01-03', payee: 'Invented Lender', amount: '1300.00', to_base: 1300,
      currency: 'cad', plaid_account_id: H.ACCT['chequing-a'], manual_account_id: null },
    matches: { request_start_date: H.START, request_end_date: last, expected_occurrence_dates: due, found_transactions: found.map(row => ({ date: row.date, transaction_id: row.id })),
      missing_transaction_dates: due.filter(date => !found.some(row => pairs[row.id] === date)) } };
}
// Not a mortgage but a car loan: its debit is filed as an ordinary purchase.
const car = canonical => {
  const debt = canonical.debts.find(row => row.id === 'mortgage');
  Object.assign(debt, { id: 'carloan', label: 'Invented car loan', secured: false });
  canonical.plan.obligations[0].debtId = 'carloan';
  return canonical;
};

// After each reading [first period, second period, is the loan's row paid]; then the saved Surplus of both. One household per saver.
async function play(payments, { pairs = {}, tie = linked, edit = x => x } = {}) {
  const all = rowsFor({ drop: e => e.kind === 'mortgage' && e.econ.due === H.day(DUE),
    rows: () => [{ acct: 'chequing-b', date: '2026-10-17', cents: 80000, from: at('2026-10-17', 8) }, ...payments] })
    .map(row => (row.payee === 'Invented Lender' ? { ...row, notes: null, ...tie } : row));
  const october = all.find(row => row.payee === 'Invented Lender' && row.date === '2026-10-03'), paired = { [october.id]: '2026-10-03', ...pairs }, out = {};
  for (const saver of ['refresh', 'timer']) {
    const session = driver.session(), page = [];
    for (const day of DAYS) {
      const t = at(day, 12), step = () => [edit(H.canonical()), H.iso(t), { ...H.snapshot(all, t - 600000), recurring: [item(day, paired, all)] }];
      const { data } = await session.refresh(...step(), 'ok', saver === 'refresh'), ended = PERIODS.filter(period => period.end < day).at(-1);
      if (saver === 'timer' && ended) await session.timed(...step(), ended);
      const views = driver.advise(data).payPeriodViews, view = start => views.find(row => row.start === start);
      const row = view(NEXT).bills.find(bill => bill.id === 'mortgage-pay');
      page.push([...[FIRST, NEXT].map(start => Math.round(view(start).stackSummary.surplus.amount * 100) / 100), row.status === 'PAID' && row.remaining === 0]);
    }
    const closes = session.rows.map(row => JSON.parse(row.record).content).filter(row => row.kind === 'closing' && row.closingState === 'complete-at-capture');
    out[saver] = { page, saved: PERIODS.map(({ start }) => closes.filter(row => row.period.start === start).map(row => row.publication.closeStackSurplus.amount)) };
  }
  return out;
}
const check = (result, page, saved) => { for (const [saver, got] of Object.entries(result)) assert.deepEqual(got, { page, saved }, saver); };
const paidOn = day => DAYS.map(date => [2173, date === '2026-11-13' ? 725 : 45, date >= day]);
const ONCE = [[2173], [725]];
const early = [loan('2026-10-28', { id: 9201 })], pair = { pairs: { 9201: DUE } };

const tests = {
  async 'control: paid on its due day'() { check(await play([loan(DUE, { id: 9201 })], pair), paidOn(DUE), ONCE); },
  async 'six days early, across the payday, paired with Nov 3: counts once, in the period it is due, and both periods save'() { check(await play(early, pair), paidOn('2026-10-28'), ONCE); },
  async 'the same for a car loan filed as an ordinary purchase'() { check(await play([loan('2026-10-28', { id: 9201, cat: 'Misc' })], { ...pair, edit: car }), paidOn('2026-10-28'), ONCE); },
  async 'pending on the last day of the first period, posted under a new id on the payday'() {
    check(await play([loan('2026-10-29', { id: 9201, pending: true, plaid: 'P1', until: at(NEXT, 8) }), loan(NEXT, { id: 9202, plaid: 'S1', pplaid: 'P1' })], { pairs: { 9202: DUE } }), paidOn(NEXT), ONCE);
  },
  // No pairing, so nothing says it is November's: the extra payment is right to the dollar, with the note as with the link.
  async 'control: an extra payment beside the regular one, named by a note or a link and not paired, comes off where it left'() {
    for (const tie of [noted, linked]) {
      check(await play([...early, loan(DUE, { id: 9202 })], { tie, pairs: { 9202: DUE } }), paidOn(DUE).map(([first, ...rest]) => [first - 1300, ...rest]), [[873], [725]]);
    }
  },
};
(async () => {
  await driver.ready;
  // A first throwaway reading loads the engine.
  await driver.session().refresh(H.canonical(), H.iso(at('2026-09-30', 10)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-09-30', 9)), 'ok', false);
  const part = process.argv[2] || '';
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (!name.includes(part)) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.message || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
