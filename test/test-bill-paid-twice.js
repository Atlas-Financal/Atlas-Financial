'use strict';
/* A bill paid twice in one pay period lowers Surplus once for each payment, and reads paid (#2505), when both payments
 * carry the bill's own tie: its Lunch Money recurring link or the exact "bill paid:" note. Without the tie nothing is
 * matched by Atlas and the reading is as it was (#2540: a lower bill with one tied payment is paid, nothing left).
 * Invented world: pay 1,000 every second Friday, Budget 200 (none of it spent in the period read), hydro 120 due Oct 28.
 * By hand, two payments of 120 on Oct 28 and Oct 30:  1,000 - 200 set aside - 120 - 120 = 560;  once over  1,000 - 240 = 760.
 * One payment, or two parts of 60:  1,000 - 200 - 120 = 680;  once over 880.
 * `node test/test-bill-paid-twice.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');

const [FIRST, NEXT, AFTER] = ['2026-10-09', '2026-10-23', '2026-11-06'], PAYEE = 'Invented hydro';
const TIES = { none: {}, link: { raw: { recurring_id: 7001 } }, note: { notes: 'bill paid: ' + PAYEE } };
const paid = (date, amount, tie = 'none', extra) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: PAYEE, ...TIES[tie], ...extra });
const OPEN = '2026-11-02', OVER = '2026-11-09', ONE = '2026-10-28', TWO = '2026-10-30';

// Surplus of the Oct 23 to Nov 5 period, running and once over.
function read(rows, bill = {}) {
  return [OPEN, OVER].map(day => {
    const w = H.baseWorld(day), at = day + 'T18:00:00Z';
    w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200; w.income[0].amount = 1000;
    w.bills = [{ id: 'hydro', label: PAYEE, amount: 120, frequency: 'monthly', day: 28, confidence: 'confirmed', payee: PAYEE,
      rule: { lunchMoneyItemNames: [PAYEE], lunchMoneyRecurringIds: ['7001'] }, ...bill }];
    w.transactions = [...[FIRST, NEXT, AFTER].flatMap(date => [
      { account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
      { account: 'chequing-b', amount: date === NEXT ? 0 : 200, date, category: 'Groceries', payee: 'Invented grocer' }]), ...rows]
      .filter(row => row.date <= day && row.amount !== 0).map((row, i) => H.lm({ id: 600000 + i, ...row }));
    w.amountHistory = { transactions: ['07', '08', '09'].map((month, i) => H.lm({ id: 700000 + i, ...paid(`2026-${month}-28`, 120) })) };
    H.productionOpening(w);
    const payload = H.rawPayload(w), plan = H.planOf(w);
    payload.fetchedAt = at;
    for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
    const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, plan), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
    const advice = Forecast.recommend(data.plan, day, { debts: data.debts, currentPeriodActuals: data.liveOverlay.currentPeriodActuals, periods: [] });
    const view = advice.payPeriodViews.find(row => row.start === NEXT);
    return view.stackSummary.surplus.amount ?? view.balanceAfterDeductions;
  });
}

test('two tied payments of one bill both come off Surplus', () => {
  for (const [first, second] of [['note', 'note'], ['link', 'link'], ['note', 'link'], ['link', 'note']]) {
    assert.deepEqual(read([paid(ONE, 120, first), paid(TWO, 120, second)]), [560, 760], first + ' then ' + second);
  }
  assert.deepEqual(read([paid(ONE, 120, 'link'), paid(TWO, 126, 'link')]), [554, 754], 'another amount');
  assert.deepEqual(read([paid(ONE, 120, 'note'), paid(TWO, 120, 'note', { payee: 'Invented bank transfer' })]), [560, 760], 'the note alone names the bill');
});

test('one payment, two parts and a lower bill read as before', () => {
  assert.deepEqual(read([paid(ONE, 120, 'note')]), [680, 880], 'one payment');
  for (const tie of ['note', 'link']) assert.deepEqual(read([paid(ONE, 60, tie), paid(TWO, 60, tie)]), [680, 880], 'two parts by ' + tie);
  assert.deepEqual(read([paid(ONE, 60, 'note')]), [740, 940], 'a lower bill is paid, nothing left');
});

test('no tie on the second payment: as before; one of them given back: paid once', () => {
  assert.deepEqual(read([paid(ONE, 120, 'note'), paid(TWO, 120)]), [680, 760], 'no tie');
  assert.deepEqual(read([paid(ONE, 120), paid(TWO, 120)]), [680, 760], 'no tie on either');
  const back = { account: 'chequing-a', amount: -120, date: '2026-10-31', category: 'Utilities', payee: PAYEE };
  // RE-POINT (one rule for money that comes back): the second 120 came off once and comes back once, as with one payment: 1,000 - 120 = 880 once over.
  // It read 760, 120 too low.
  assert.deepEqual(read([paid(ONE, 120, 'note'), paid(TWO, 120, 'note'), back]), [680, 880], 'one of them returned');
});

test('a tied second payment counts while it is still pending, as it will once posted', () => {
  assert.deepEqual(read([paid(ONE, 120, 'note'), paid(TWO, 120, 'note', { pending: true })]), [560, 760]);
});

test('money back that could be the second payment leaves the reading as it was, however it is filed', () => {
  const twice = [paid(ONE, 120, 'note'), paid(TWO, 120, 'note')];
  const back = (amount, extra) => ({ account: 'chequing-a', amount: -amount, date: '2026-10-31', payee: 'Invented refund', category: 'Utilities', ...extra });
  for (const [name, credits] of [
    ['as the payment was filed', [back(120)]],
    ['with no category', [back(120, { category: undefined })]],
    ['as Groceries', [back(120, { category: 'Groceries' })]],
    ['on the Weekly account', [back(120, { account: 'chequing-b' })]],
    ['in two halves', [back(60), back(60, { date: '2026-11-01' })]],
  ]) assert.deepEqual(read([...twice, ...credits]), [680, 760], name);
});

test('money that cannot be the second payment does not switch it off', () => {
  const twice = [paid(ONE, 120, 'note'), paid(TWO, 120, 'note')];
  // The pay of 1,000 is in every one of these readings.
  const refund = { account: 'chequing-a', amount: -35, date: '2026-10-31', category: 'Groceries', payee: 'Invented grocer' };
  assert.equal(read([...twice, refund])[0], 560, 'an unrelated refund of another amount');
  assert.equal(read([...twice, { ...refund, amount: -120, date: '2026-10-27' }])[0], 560, 'money in before the bill was paid');
  assert.equal(read([...twice,
    { account: 'chequing-b', amount: 120, date: '2026-10-31', payee: 'TV195 TFR-TO C/C', category: 'Transfer' },
    { account: 'chequing-a', amount: -120, date: '2026-10-31', payee: 'TV195 TFR-FR C/C', category: 'Transfer' }])[0], 560, 'moved between the household accounts');
});
