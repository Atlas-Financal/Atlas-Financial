'use strict';
/* A completed pay period never prints "Remaining bills to pay $0.00" beside
 * an unpaid bill. It is settlement evidence, not an amount due, so its
 * actionable remainder stays 0. The completed period owns the row and publishes
 * `unconfirmedBills`: the bills its evidence does not prove paid, printed
 * "Not confirmed paid". Invented case, hand-computed here:
 *
 *   internet  60, paid Sep 28 (posted debit)      -> paid
 *   water    120, due Oct 1, no matching debit    -> unpaid, remaining 120
 *   total 180 = paid 60 + not confirmed paid 120
 *
 * Before the fix the period printed "Remaining bills to pay $0.00" beside a
 * water row that said Remaining $120.00, and paid + remaining != total.
 *
 * Runs the production observation path (scripts/live-plan via the
 * acceptance harness's dataOf) and Forecast.recommend. The old Budget page's bills block
 * markup for the period retired with that page.
 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const H = require('./acceptance/harness');
const F = require('../public/forecast');

const PAID = 60, UNPAID = 120, TOTAL = PAID + UNPAID;
function world(extraBills = []) {
  const w = H.baseWorld();
  w.bills = [
    { id: 'net', label: 'Invented internet', amount: PAID, frequency: 'monthly', day: 28, confidence: 'confirmed', payee: 'Invented net co' },
    { id: 'water', label: 'Invented water', amount: UNPAID, frequency: 'monthly', day: 1, confidence: 'confirmed', payee: 'Invented water co' },
    ...extraBills,
  ];
  // RP-BILLS owner Rule 2 (a name alone never settles a bill): the payee-only internet bill needs its own payment
  // history, so the world carries August's posted 60 (the prior occurrence, Aug 28) before the Sep 28 payment.
  w.transactions = [
    H.lm({ id: 900000, date: '2026-08-28', amount: PAID, category: 'Internet', account: 'chequing-a', payee: 'Invented net co' }),
    H.lm({ id: 900001, date: '2026-09-25', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ id: 900002, date: '2026-09-28', amount: PAID, category: 'Internet', account: 'chequing-a', payee: 'Invented net co' }),
    H.lm({ id: 900004, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
  ];
  return w;
}
function closedPeriod(w) {
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null, 'invented observation is accepted');
  const advice = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet });
  const p = advice.payPeriodViews.find(v => v.start === '2026-09-25');
  assert.ok(p && p.lookback === true, 'Sep 25 - Oct 8 is the completed period');
  return p;
}
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

{
  const p = closedPeriod(world());
  const water = p.bills.find(b => b.id === 'water');
  eq(water.status, 'planned', 'no evidence proves the water bill paid');
  eq(water.remaining, UNPAID);
  eq(p.totalBillsThisPeriod, TOTAL);
  eq(p.paidBills, PAID);
  eq(p.unconfirmedBills, UNPAID, 'the unpaid bill is not confirmed paid');
  eq(p.remainingBills, 0, 'a completed period is not a second amount due');
  eq(Math.round((p.paidBills + p.unconfirmedBills) * 100), Math.round(p.totalBillsThisPeriod * 100), 'paid + not confirmed = total');
}

// Every bill paid: nothing remains.
{
  const w = world();
  // RP-BILLS owner Rule 2: the water payment needs its own history too: September's posted 120 (Sep 1).
  w.transactions.splice(2, 0, H.lm({ id: 900005, date: '2026-09-01', amount: UNPAID, category: 'Water',
    account: 'chequing-a', payee: 'Invented water co' }), H.lm({ id: 900003, date: '2026-10-01', amount: UNPAID, category: 'Water',
    account: 'chequing-a', payee: 'Invented water co' }));
  const p = closedPeriod(w);
  eq(p.bills.find(b => b.id === 'water').status, 'PAID');
  eq(p.unconfirmedBills, 0);
  eq(p.paidBills, TOTAL);
}

// Production path (Atlas #931 blocker 1): a dated bill in the completed
// window keeps its row when its amount is unknown. It withholds the total
// both alone and beside a known unpaid bill.
for (const extra of [[], [{ id: 'water2', label: 'Invented second water', amount: UNPAID, frequency: 'monthly',
  day: 3, confidence: 'confirmed', payee: 'Invented water two' }]]) {
  const w = world([{ id: 'mystery', label: 'Invented unknown bill', amount: null, frequency: 'monthly', day: 2,
    confidence: 'confirmed', payee: 'Invented mystery co' }, ...extra]);
  w.bills = w.bills.filter(b => b.id !== 'water');
  const p = closedPeriod(w);
  const mystery = p.bills.filter(b => b.id === 'mystery');
  eq(mystery.map(b => [b.date, b.amount, b.remaining, b.settlement]), [
    ['2026-10-02', null, null, 'unverified'],
  ], 'the owning period retains one unpriced, unverified occurrence');
  eq(p.unconfirmedBills, null, 'an unknown in-window amount makes the figure unknown, never a smaller known sum');
  eq(p.unconfirmedBillsTrust, 'unavailable');
  eq(p.remainingBills, 0, 'the actionable remainder boundary is unchanged');
  eq(p.totalBillsThisPeriod, null, 'the completed total never sums an unknown amount as 0');
}

// Atlas #931 blocker 2: an estimated amount keeps its estimate qualification,
// alone or mixed with a confirmed amount (estimated 120 + confirmed 40 = 160).
for (const mixed of [false, true]) {
  const w = world(mixed ? [{ id: 'gas', label: 'Invented gas', amount: 40, frequency: 'monthly', day: 2,
    confidence: 'confirmed', payee: 'Invented gas co' }] : []);
  w.bills.find(b => b.id === 'water').confidence = 'estimated';
  const p = closedPeriod(w);
  eq(p.unconfirmedBills, UNPAID + (mixed ? 40 : 0));
  eq(p.unconfirmedBillsTrust, 'estimated', 'an estimated contributing amount stays estimated');
}
// All-confirmed control: calculated, no estimate marker.
{
  const p = closedPeriod(world());
  eq(p.unconfirmedBillsTrust, 'calculated');
}

// An unknown amount makes the remainder unknown, never a smaller known sum.
// Exercise the row reducer directly for mixed and undated inputs.
{
  const { readForecastSource } = require('./lib/engine-source');
  const fnSrc = s => { const m = readForecastSource()
    .match(new RegExp('^  function ' + s + '\\([\\s\\S]*?\\n  \\}$', 'm')); assert.ok(m, s); return m[0]; };
  const lib = vm.runInNewContext(`const roundCent = n => Math.round(n * 100) / 100;
${fnSrc('historicalUnconfirmedBills')}
({ historicalUnconfirmedBills })`, {});
  eq(lib.historicalUnconfirmedBills([{ status: 'PAID', remaining: 0 }, { status: 'planned', remaining: UNPAID }]), UNPAID);
  eq(lib.historicalUnconfirmedBills([{ status: 'planned', remaining: UNPAID }, { status: 'planned', remaining: null, amount: null }]), null);
  eq(lib.historicalUnconfirmedBills([{ status: 'planned', remaining: UNPAID }, { status: 'unknown', remaining: 5 }]), null);
  eq(lib.historicalUnconfirmedBills([{ status: 'planned', remaining: UNPAID }, { needsDate: true, status: 'planned', remaining: 9 }]), UNPAID,
    'an undated row keeps its own date-unknown handling');
}
console.log(`  PASS  completed periods publish bills not confirmed paid, never a $0 remainder (${checks} checks)`);
