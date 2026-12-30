'use strict';
/* A bill without a rule of its own is paid by the charge linked to its Lunch Money item, once (#2722). The plan bill says which item it
 * is (`lunchMoneyRecurringId`); the item's id is the tie, never a name or an amount.
 * Invented household, pay period Dec 18 to 31, through the real refresh, the save and the page's own Forecast. By hand:
 *   pay 2,000, groceries 200 (planned 200), one subscription of 20 on Dec 22.
 *   counted once: 2,000 - 200 - 20 = 1,780.   Counted as spending and as a bill still due: 2,000 - (200 + 20) - 20 = 1,760.
 * Without the item in the plan, or without the link, it reads 1,760, as before.
 * `node test/test-linked-charge-pays-bill.js [part of a name]` */
process.env.REFRESH_HOUSEHOLD_START = '2026-12-18';
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor } = require('./lib/refresh-household/scenario');

const P = '2026-12-18', ITEM = 880015, OTHER = 880016;
const PAY = { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' };
const identity = { schema: H.identity.schema, billPaymentPayees: [], rules: [PAY] };
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity }); // it reads the rules anew every time
driver.setMap(H.accountMap);
const bill = (id, more = {}) => ({ id, label: 'Invented ' + id, amount: 20, day: 22, payee: 'Invented ' + id, frequency: 'monthly', confidence: 'confirmed',
  payingAccount: 'chequing-a', ...more });
const SUB = bill('sub', { lunchMoneyRecurringId: String(ITEM) });
function canonical(bills, opening) {
  const data = H.canonical(), plan = data.plan;
  plan.income = [{ ...plan.income[0], amount: 2000 }];
  plan.budget.categories = [{ ...plan.budget.categories[0], plannedPayday: 200 }];
  Object.assign(plan, { bills, obligations: [] });
  if (opening) plan.cardPurchaseCoverage.opening.asOf = opening; // the bank is read from that day on
  return data;
}
const row = (date, cents, more = {}) => ({ acct: 'chequing-a', date, cents, cat: 'Misc', payee: 'INVSUB 442', from: at(date, 8), ...more });
const linked = (item = ITEM) => ({ raw: { recurring_id: item } });
const charge = (more = {}) => row('2026-12-22', 2000, more);
const FIXED = [row('2026-12-18', -200000, { cat: 'Payroll', payee: 'Invented Employer' })];
const groceries = cents => row('2026-12-23', cents, { cat: 'Groceries', acct: 'chequing-b' });
const past = more => ['2026-10-22', '2026-11-22'].map(date => row(date, 2000, { from: 0, ...more }));
// What the page says on Dec 28, after payday on Jan 1 (saved), and on Jan 5 on a new server: Surplus, and the bill's own state.
async function play(rows, { bills = [SUB], rules = [], history = past(linked()), recurring = () => [], opening, spent = 20000 } = {}) {
  identity.rules = [PAY, ...rules];
  const session = driver.session(), all = rowsFor({ rows: () => [...FIXED, groceries(spent), ...history, ...rows], drop: () => true }), out = [];
  for (const [date, hour, restart] of [['2026-12-21', 12], ['2026-12-28', 12], ['2027-01-01', 7.5], ['2027-01-05', 12, true]]) {
    if (restart) session.restart();
    const shot = H.snapshot(all, at(date, hour) - 600000);
    const { data, check } = await session.refresh(canonical(bills, opening), H.iso(at(date, hour)), { ...shot, recurring: recurring(shot.vis) }, 'ok', true);
    if (date === '2026-12-21') continue; // the first reading after a start
    assert.equal(data.liveOverlay.applied === true && !data.liveOverlay.retainedRefresh && check?.qualified !== false, true, date + ': a whole reading of its own');
    const view = driver.advise(data).payPeriodViews.find(item => item.start === P), own = view.bills.find(item => item.id === 'sub');
    out.push([view.stackSummary.surplus.amount, own.paidState, !!view.capturedClose]);
  }
  return out;
}
const reads = (open, state, done = open, saved = true) => [[open, state, false], [done, state, saved], [done, state, saved]];
const ONCE = reads(1780, 'paid'), TWICE = reads(1760, 'not-paid');
before(() => driver.ready);
after(() => driver.close());

test('linked to its item: paid and counted once, while the period runs, when it is finished and in the saved close', async () => {
  assert.deepEqual(await play([charge(linked())]), ONCE);
  assert.deepEqual(await play([charge(linked())], { bills: [{ ...SUB, lunchMoneyRecurringId: ITEM }] }), ONCE, 'the id as a number');
  assert.deepEqual(await play([charge(linked())], { history: [] }), ONCE, 'its first charge ever');
});

test('beside Lunch Money\'s own list of the item: linked and listed is paid, listed alone is not, as with a rule', async () => {
  const item = vis => [{ id: ITEM, status: 'reviewed', description: null, transaction_criteria: { start_date: null, end_date: null, granularity: 'month', quantity: 1,
    anchor_date: '2026-10-22', payee: 'INVSUB 442', amount: '20.0000', to_base: 20, currency: 'cad', plaid_account_id: H.ACCT['chequing-a'], manual_account_id: null },
  overrides: { payee: null, notes: null, category_id: null }, matches: { request_start_date: '2026-10-01', request_end_date: '2027-01-31',
    expected_occurrence_dates: ['2026-10-22', '2026-11-22', '2026-12-22'], missing_transaction_dates: vis.some(r => r.date === '2026-12-22') ? [] : ['2026-12-22'],
    found_transactions: vis.filter(r => r.payee === 'INVSUB 442').map(r => ({ date: r.date, transaction_id: r.id })) },
  created_by: 1, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z', source: 'manual' }];
  assert.deepEqual(await play([charge(linked())], { recurring: item }), ONCE);
  assert.deepEqual(await play([charge()], { history: past(), recurring: item }), TWICE);
  const rule = { eventId: 'sub', atlasAccountId: 'chequing-a', direction: 'debit', lunchMoneyRecurringIds: [String(ITEM)], linkedFrom: '2027-06-01',
    postingDateRule: 'covers-early-or-due-on-or-before-posting', requiredCurrency: 'cad', requiredPostingEvidence: 'posted' };
  assert.deepEqual(await play([charge()], { bills: [bill('sub')], rules: [rule], history: past(), recurring: item }), TWICE);
});

test('without the tie nothing changes', async () => {
  const none = bill('sub');
  assert.deepEqual(await play([charge(linked())], { bills: [none] }), TWICE, 'the plan does not know the item');
  assert.deepEqual(await play([charge()], { history: past() }), TWICE, 'not linked');
  assert.deepEqual(await play([charge({ payee: 'Invented sub', oname: 'INVENTED SUB' })], { history: past() }), TWICE, 'the bill\'s own name and amount, not linked');
  assert.deepEqual(await play([charge(linked(OTHER))], { history: past(linked(OTHER)) }), TWICE, 'linked to another item');
  for (const junk of ['', ' ', 'sub', null, true, [String(ITEM)], '0x1']) {
    assert.deepEqual(await play([charge(linked())], { bills: [{ ...none, lunchMoneyRecurringId: junk }] }), TWICE, JSON.stringify(junk));
  }
});

test('nobody is paid by guessing', async () => {
  const twin = bill('twin', { day: 27, lunchMoneyRecurringId: String(ITEM) }), less = ([amount, ...rest]) => [amount - 20, ...rest];
  assert.deepEqual(await play([charge(linked())], { bills: [SUB, twin] }), TWICE.map(less), 'two bills name the item');
  const rule = { eventId: 'twin', atlasAccountId: 'chequing-a', direction: 'debit', lunchMoneyRecurringIds: [String(ITEM)], linkedFrom: '2027-06-01' };
  assert.deepEqual((await play([charge(linked())], { bills: [SUB, bill('twin', { day: 27 })], rules: [rule] })).map(x => x[1]), ['not-paid', 'not-paid', 'not-paid'], 'a rule of another bill names it');
  const own = { eventId: 'sub', atlasAccountId: 'chequing-a', direction: 'debit', payeePattern: 'Another name', settlesWhen: 'exact-scheduled-amount' };
  assert.deepEqual(await play([charge(linked())], { rules: [own] }), TWICE, 'a bill with a rule keeps what that rule says');
  const two = [charge({ ...linked(), id: 9301 }), charge({ ...linked(), id: 9302, date: '2026-12-24', from: at('2026-12-24', 8) })];
  assert.deepEqual(await play(two), TWICE.map(less), 'two linked charges in one period: 2,000 - 240 - 20');
});

test('one linked charge beside one that is not: the linked one is the bill, the other is spending', async () => {
  // 2,000 - (200 + 20) - 20 = 1,760, with the bill paid.
  assert.deepEqual(await play([charge({ ...linked(), id: 9301 }), charge({ id: 9302, date: '2026-12-24', from: at('2026-12-24', 8) })]), reads(1760, 'paid'));
});

test('early, late, another price, pending first, from the other chequing account', async () => {
  const on = (date, more = {}) => charge({ ...linked(), date, from: at(date, 8), ...more });
  assert.deepEqual(await play([on('2026-12-19')]), ONCE, 'three days early');
  assert.deepEqual(await play([on('2026-12-27')]), ONCE, 'five days late');
  // Posted on Jan 2: it is the next period's, as before. Here the bill stays due: 2,000 - 200 - 20.
  assert.deepEqual(await play([on('2027-01-02')]), reads(1780, 'not-paid'));
  assert.deepEqual(await play([charge({ ...linked(), cents: 2300 })]), reads(1777, 'paid'), 'three dollars more');
  assert.deepEqual(await play([charge({ ...linked(), id: 9301, pending: true, plaid: 'P1', until: at('2026-12-24', 8) }),
    charge({ ...linked(), id: 9302, plaid: 'S1', pplaid: 'P1', date: '2026-12-24', from: at('2026-12-24', 8) })]), ONCE, 'pending, then posted');
  assert.deepEqual(await play([charge({ ...linked(), acct: 'chequing-b' })]), ONCE);
});

test('a link to a charge that cannot be the bill pays nothing, and the period waits for the ledger, as with a rule', async () => {
  // 90 for a bill of 20: 2,000 - 290 - 20 = 1,690.
  assert.deepEqual(await play([charge({ ...linked(), cents: 9000 })]), reads(1690, 'not-paid', 1690, false));
});

// The bank gives the 20 of Dec 22 back on Dec 26. The bill is open again: 2,000 - groceries - 20. Filed under Groceries the pair is nothing
// there. Filed under a category without a budget the charge is spending and the money back is not (#2668), unless the bank's return is
// matched to its one charge: then 20 too low, as without the tie, never too high.
const returned = (more = {}) => row('2026-12-26', -2000, { payee: 'RETURNED ITEM INVSUB', ...linked(), ...more });
test('a payment the bank returned does not leave the bill paid, also when the months before had the same amount', async () => {
  for (const [spent, open] of [[20000, 1780], [30000, 1680]]) {
    for (const opening of [undefined, '2026-10-01']) {
      for (const cat of ['Groceries', 'Misc']) {
        const unclear = cat === 'Misc' && opening, name = [spent, opening, cat].join(' '), filed = { ...linked(), cat };
        const more = { spent, opening, history: past(filed) };
        assert.deepEqual(await play([charge(filed)], more), reads(open, 'paid'), name + ': not returned');
        assert.deepEqual(await play([charge(filed), returned({ cat })], more), reads(unclear ? open - 20 : open, 'not-paid'), name);
        // Paid again on Dec 27: that one is the bill.
        assert.deepEqual(await play([charge(filed), returned({ cat }), row('2026-12-27', 2000, filed)], more), reads(unclear ? open - 20 : open, 'paid'), name + ': paid again');
      }
    }
  }
});

test('other returns while the months before had the same amount', async () => {
  const filed = { ...linked(), cat: 'Groceries' }, more = { spent: 30000, opening: '2026-10-01', history: past(filed) }, OPEN = reads(1680, 'not-paid'), PAID = reads(1680, 'paid');
  const back = extra => returned({ cat: 'Groceries', ...extra });
  assert.deepEqual(await play([charge(filed), back({ raw: {} })], more), OPEN, 'a return without a link');
  assert.deepEqual(await play([charge(filed), back({ date: '2026-12-22', from: at('2026-12-22', 9) })], more), OPEN, 'on the same day');
  const old = row('2026-11-25', -2000, { from: 0, payee: 'RETURNED ITEM INVSUB', ...filed }), again = row('2026-11-27', 2000, { from: 0, ...filed });
  assert.deepEqual(await play([charge(filed)], { ...more, history: [...past(filed), old, again] }), PAID, 'last month\'s came back and was paid again');
  assert.deepEqual(await play([charge(filed), back()], { ...more, history: [...past(filed), old, again] }), OPEN, 'last month\'s, and this one');
  assert.deepEqual((await play([charge(filed), back({ date: '2027-01-02', from: at('2027-01-02', 8) })], more)).slice(0, 2), PAID.slice(0, 2), 'returned after payday: paid until then');
  assert.deepEqual((await play([charge(filed), back({ payee: 'INVSUB 442 REFUND' })], more)).map(x => x[1]), ['paid', 'paid', 'paid'], 'money back from the shop is no bank return');
  assert.deepEqual((await play([charge(filed), back({ raw: { recurring_id: OTHER } })], more)).map(x => x[1]), ['paid', 'paid', 'paid'], 'the return of another item');
});
