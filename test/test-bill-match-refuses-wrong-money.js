'use strict';
/* Finish-line audit finding 2 (#821 6788704527): bill matching never takes
 * money that is not the bill's, and never counts a bill payment twice.
 *
 * (a) A same-day identity match or a near-due one refuses a debit whose
 *     amount is inconsistent with the bill. For a default rule, that means
 *     more than 1.5 times the occurrence's scheduled amount. A 400.00
 *     Groceries purchase at a shop whose name contains a 15.00 bill's payee
 *     stays Groceries spending.
 * (b) Same-day identity debits that add up to the plan are the bill's payment,
 *     in pieces (OD-050 and the paid-in-pieces rule).
 * (c) Each debit is counted once. There is no to-confirm hold (3.3 decision 3):
 *     a debit that is not tied to the bill is ordinary spending, and the bill
 *     stays due.
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js
 * fromObservation (harness) -> packet -> Forecast.recommend's current-period
 * bill rows, household budget and balance after deductions. Every expected
 * value is hand-written. Invented numbers only. Invented pay: 1,400 on
 * Oct 9; household budget 400 (Groceries 300, Eating out 100).
 *
 * `node test/test-bill-match-refuses-wrong-money.js`
 */
const F = require('../public/forecast.js');
const H = require('./acceptance/harness.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const payroll = () => H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
  payee: 'Invented employer' });
const debit = (date, amount, payee, category = 'Utilities', extra = {}) =>
  H.lm({ date, amount, category, account: 'chequing-a', payee, ...extra });
const STREAM = { id: 'stream', label: 'Invented stream', amount: 15, frequency: 'monthly', day: 12,
  confidence: 'confirmed', payee: 'Invented mart' };
const BIG = { id: 'big', label: 'Invented big bill', amount: 400, frequency: 'monthly', day: 12,
  confidence: 'confirmed', payee: 'Invented biller' };

// A recurring bill settles on its payee only with its
// own payment history, so each world carries one earlier posted payment of the bill's amount (Sep 12,
// outside the Oct 9 pay period, so it adds nothing to Other or the balance). No expectation changes.
const history = bills => bills.map(b => debit('2026-09-12', b.amount, b.payee, b.id === 'stream' ? 'Subscriptions' : 'Utilities'));
function run(bills, txs, asOf, opts = {}) {
  const w = H.baseWorld(asOf);
  w.bills = bills;
  w.transactions = [payroll()].concat(opts.noHistory ? [] : history(bills), txs);
  const r = H.observe(w);
  if (r.error) throw r.error;
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  const periods = (rec.defaultView && rec.defaultView.calendarPeriods) || [];
  const current = periods.find(p => p.start <= w.asOf && p.end >= w.asOf) || periods[0];
  const view = (rec.payPeriodViews || []).find(v => v.start <= w.asOf && v.end >= w.asOf) || {};
  const budget = id => {
    const row = ((current && current.householdBudget) || []).find(x => x && (id === 'other' ? x.otherSpending : x.id === id));
    return row && typeof row.spent === 'number' ? row.spent : 0;
  };
  const debits = (r.packet.transactions || []).filter(t => Number(t.amount) > 0);
  return {
    plan: r.plan, packet: r.packet, rec, period: current, debits, budget,
    bad: view.balanceAfterDeductions,
    bill: id => ((current && current.bills) || []).find(b => b.id === id) || null,
    held: id => debits.filter(t => t.nearDueBillCandidate && t.nearDueBillCandidate.id === id)
      .map(t => Number(t.amount)).sort((a, b) => b - a),
    represented: id => (r.packet.representedActuals || []).filter(a => a.id === id),
    classify: t => F.classifyCurrentPeriodTransaction(t, r.plan, { packet: r.packet, currentPeriodActuals: r.packet }),
  };
}
const stillDue = (b, remaining) => !!(b && b.status !== 'PAID' && b.settlement === 'unverified' && b.remaining === remaining);
const desc = b => b ? `${b.status}/${b.settlement}/${b.remaining}` : 'missing';

console.log('(a) A purchase at a shop whose name contains the bill payee stays that shop\'s spending');
{
  const res = run([{ ...STREAM }], [debit('2026-10-12', 400, 'Invented mart superstore', 'Groceries')]);
  ok(res.represented('stream').length === 0, 'on the due date, the 400 purchase does not settle the 15 bill',
    JSON.stringify(res.represented('stream')));
  ok(stillDue(res.bill('stream'), 15), 'the 15 bill stays due with 15 reserved (was Paid at 400)', desc(res.bill('stream')));
  ok(res.budget('groceries') === 400, 'Groceries spending counts the 400 (was 0)', String(res.budget('groceries')));
  // Amendment 3.7: the Budget deduction is one pot, max(total budgeted 400, total spent 400) = 400,
  // so the unused Restaurants 100 offsets the Groceries overage: 1,400 - 15 bill - 400 = 985 (the per-row 885 is retired).
  ok(res.bad === 985, 'balance after deductions 985 = 1,400 - 15 bill - max(400 budgeted, 400 spent) (3.7 one pot; was 885 per row)', String(res.bad));
}
{
  const res = run([{ ...STREAM }], [debit('2026-10-14', 400, 'Invented mart superstore', 'Groceries')]);
  ok(res.held('stream').length === 0, 'two days after the due date, the 400 purchase is not held for the bill',
    JSON.stringify(res.held('stream')));
  ok(res.budget('groceries') === 400 && stillDue(res.bill('stream'), 15),
    'Groceries counts the 400 and the bill stays due', `${res.budget('groceries')} ${desc(res.bill('stream'))}`);
}
// Payee history alone ties a short payment only when the bill's own history has such payments (here: within 10 percent
// of the plan). The history is one 15, so a 10 is not tied and the 15 stays due.
console.log('(a) The tolerance is 1.5 times the scheduled amount, upper bound only');
for (const [amount, paid] of [[15, true], [14, true], [10, false], [22.5, true], [22.51, false], [23, false]]) {
  const res = run([{ ...STREAM }], [debit('2026-10-12', amount, 'Invented mart', 'Subscriptions')]);
  const b = res.bill('stream');
  ok(paid ? (b && b.status === 'PAID') : stillDue(b, 15),
    `a ${amount} same-day payment ${paid ? 'settles' : 'does not settle'} the 15 bill`, desc(b));
}
{
  // The tied side of the same 10: the note names the bill, so it is paid at 10. By hand: 1,400 - 10 - 400 = 990.
  const res = run([{ ...STREAM, rule: { lunchMoneyItemNames: ['Invented stream'] } }],
    [debit('2026-10-12', 10, 'Invented mart', 'Subscriptions', { notes: 'bill paid: Invented stream' })]);
  const b = res.bill('stream');
  ok(b && b.status === 'PAID' && b.actual === 10 && b.remaining === 0 && res.bad === 990,
    'a 10 payment whose note names the bill pays it at 10', `${desc(b)} ${b && b.actual} ${res.bad}`);
}
{
  // A rule that states its own amount semantics keeps them: amount-at-least
  // settles on a payment above the scheduled amount.
  // LANE-F F7: a recurring bill settles on its payee only with qualifying payment history, so last month's posted 15 is in the world.
  const res = run([{ ...STREAM, rule: { settlesWhen: 'amount-at-least' } }],
    [debit('2026-09-12', 15, 'Invented mart', 'Subscriptions'), debit('2026-10-12', 60, 'Invented mart', 'Subscriptions')], undefined, { noHistory: true });
  ok(res.bill('stream') && res.bill('stream').status === 'PAID',
    'an amount-at-least rule still settles on 60 against 15', desc(res.bill('stream')));
}

console.log('(b) Two same-day payments that add up to the plan are the bill\'s payment; neither lands in Other');
{
  const res = run([{ ...BIG }], [debit('2026-10-12', 200, 'Invented biller'), debit('2026-10-12', 200, 'Invented biller')]);
  // The two add up to the 400 plan, so they are the bill's payment, not candidates waiting to be confirmed.
  const oct = res.debits.filter(t => t.date === '2026-10-12');
  const claims = res.represented('big');
  ok(res.held('big').length === 0, 'neither 200 payment is left waiting to be confirmed', JSON.stringify(res.held('big')));
  ok(claims.length === 1 && claims[0].date === '2026-10-12' && claims[0].actual === 400 && (claims[0].transactionIds || []).length === 2
    && res.bill('big') && res.bill('big').status === 'PAID' && res.bill('big').remaining === 0 && res.bill('big').actual === 400,
  'two 200 payments tied to one occurrence add up: one Oct 12 claim of 400 holding both', JSON.stringify(claims));
  ok(oct.length === 2 && oct.every(t => t.representedBill === true && res.classify(t).householdSpending === false),
    'neither is household spending');
  ok(res.budget('other') === 0, 'Other spending 0 (was 400)', String(res.budget('other')));
  ok(res.bill('big') && res.bill('big').status === 'PAID' && res.bill('big').remaining === 0,
    'the bill is PAID by the two pieces, nothing reserved', desc(res.bill('big')));
  ok(res.bad === 600, 'balance after deductions 600 = 1,400 - 400 bill - 400 budget (was 200)', String(res.bad));
}
{
  const res = run([{ ...BIG }], [debit('2026-10-12', 400, 'Invented biller'), debit('2026-10-12', 35, 'Invented biller')]);
  // With the bill's own history, the exact same-day 400 ticks the bill; the 35 fee is not its payment.
  ok(res.bill('big') && res.bill('big').status === 'PAID' && res.bill('big').actual === 400 && res.represented('big').length === 1,
    'a full payment plus a same-day 35 fee: only the 400 settles the bill (Paid at 400, one receipt)', desc(res.bill('big')));
  ok(res.budget('other') === 35, 'the 35 fee stays in Other, counted once (was 435)', String(res.budget('other')));
  ok(res.bill('big') && res.bill('big').remaining === 0, 'nothing of the bill stays reserved once the 400 settles it', desc(res.bill('big')));
  // 3.7: the 35 fee is spent inside the pot, max(400, 35) = 400, so 1,400 - 400 bill - 400 = 600 (565 was the per-row sum).
  ok(res.bad === 600, 'balance after deductions 600 = 1,400 - 400 - max(400 budgeted, 35 spent) (3.7; was 565)', String(res.bad));
}

console.log('(c) Each debit is counted once: an untied debit is spending, and the bill stays due');
{
  // Control: a clean payment on the due date, then a fee two days later.
  const clean = run([{ ...BIG }], [debit('2026-10-12', 400, 'Invented biller'), debit('2026-10-14', 35, 'Invented biller')]);
  ok(clean.bill('big') && clean.bill('big').status === 'PAID' && clean.budget('other') === 35 && clean.bad === 600,
    'control: Paid 400 plus a 35 fee in Other, balance 600 (3.7 pot; same as the same-day pair above)',
    `${desc(clean.bill('big'))} ${clean.budget('other')} ${clean.bad}`);
}
{
  const res = run([{ ...BIG }], [debit('2026-10-12', 150, 'Invented biller'), debit('2026-10-12', 150, 'Invented biller'),
    debit('2026-10-12', 150, 'Invented biller')]);
  // None of the three is tied (150 is far from 400), so nothing is held or claimed. By hand: the bill keeps its 400 due,
  // the three are 450 of spending, once, and 1,400 - 400 bill - max(400 budgeted, 450 spent) = 550.
  const oct = res.debits.filter(t => t.date === '2026-10-12');
  ok(res.bill('big') && res.bill('big').status !== 'PAID' && res.bill('big').remaining === 400
    && !res.represented('big').some(claim => claim.date === '2026-10-12') && res.held('big').length === 0,
  'three 150 payments on a 400 bill: the bill stays due at 400, none is held or claimed',
  `${desc(res.bill('big'))} ${JSON.stringify(res.held('big'))}`);
  ok(oct.length === 3 && oct.every(t => res.classify(t).householdSpending === true) && res.budget('other') === 450 && res.bad === 550,
    'the three 150s are spending, once: Other 450, balance 550', `${res.budget('other')} ${res.bad}`);
}
{
  // #962 D3's two near-due charges: the 90 payment is held, the 25 charge
  // beyond the 90 reserve is counted as spending, not hidden.
  const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12,
    confidence: 'confirmed', payee: 'Invented hydro' };
  const res = run([HYDRO], [debit('2026-10-10', 90, 'Invented hydro'), debit('2026-10-13', 25, 'Invented hydro')]);
  // D12: the 90 two days early, with the bill's history, ticks the bill (Paid at 90); the later 25 is not its payment.
  ok(res.bill('hydro') && res.bill('hydro').status === 'PAID' && res.bill('hydro').actual === 90 && res.represented('hydro').length === 1,
    'near due: the 90 settles the 90 bill (Paid at 90, one receipt)', desc(res.bill('hydro')));
  ok(res.budget('other') === 25 && res.bill('hydro') && res.bill('hydro').remaining === 0,
    'the 25 charge stays in Other (was hidden); nothing of the bill stays reserved', `${res.budget('other')} ${desc(res.bill('hydro'))}`);
  // A lone payment within 1.5x, with the bill's history (D12 +-2 days), ticks the bill at the amount paid:
  // Balance = 1,400 - amount paid - 400 budget (880 for 120, 866 for 134; main reserved only 90 and printed 910).
  for (const amount of [120, 134]) {
    const lone = run([HYDRO], [debit('2026-10-14', amount, 'Invented hydro')]);
    ok(lone.bill('hydro') && lone.bill('hydro').status === 'PAID' && lone.bill('hydro').actual === amount && lone.budget('other') === 0
      && lone.bad === 1400 - amount - 400,
      `a lone ${amount} payment two days late on a 90 bill settles it at ${amount} (balance ${1400 - amount - 400})`,
      `${desc(lone.bill('hydro'))} ${lone.budget('other')} ${lone.bad}`);
  }
  // 120 + 25 on a 90 bill: the 120 is its payment, the smaller charge never takes its place.
  const bigSmall = run([HYDRO], [debit('2026-10-13', 120, 'Invented hydro'), debit('2026-10-14', 25, 'Invented hydro')]);
  // With history the 120 ticks the bill at 120 and the 25 is spending: 1,400 - 120 - max(400, 25) = 880.
  ok(bigSmall.bill('hydro') && bigSmall.bill('hydro').status === 'PAID' && bigSmall.bill('hydro').actual === 120
    && bigSmall.budget('other') === 25 && bigSmall.bad === 880,
    '120 + 25 near a 90 bill: the 120 settles it (Paid at 120), the 25 is spending (balance 880, 3.7 pot)',
    `${desc(bigSmall.bill('hydro'))} ${bigSmall.budget('other')} ${bigSmall.bad}`);
  // Three payments near a 120 bill, none tied (100 is more than 10 percent short of it). By hand: the bill keeps its 120
  // due, the three are 125 of spending, once, and 1,400 - 120 - max(400, 125) = 880.
  const WATER = { id: 'water', label: 'Invented water', amount: 120, frequency: 'monthly', day: 12,
    confidence: 'confirmed', payee: 'Invented water co' };
  const three = run([WATER], [debit('2026-10-10', 100, 'Invented water co'), debit('2026-10-13', 15, 'Invented water co'),
    debit('2026-10-14', 10, 'Invented water co')]);
  ok(three.bill('water') && three.bill('water').status !== 'PAID' && three.bill('water').remaining === 120
    && three.represented('water').length === 0 && three.held('water').length === 0 && three.budget('other') === 125 && three.bad === 880,
  '100 + 15 + 10 near a 120 bill: the bill stays due at 120, all 125 is spending (balance 880)',
  `${desc(three.bill('water'))} ${JSON.stringify(three.held('water'))} ${three.budget('other')} ${three.bad}`);
  const above = run([HYDRO], [debit('2026-10-14', 136, 'Invented hydro')]);
  ok(above.held('hydro').length === 0 && above.budget('other') === 136,
    'a lone 136 payment (above 1.5x 90 = 135) is refused and stays spending', `${JSON.stringify(above.held('hydro'))} ${above.budget('other')}`);
  const loneSame = run([HYDRO], [debit('2026-10-12', 134, 'Invented hydro')]);
  ok(loneSame.bill('hydro') && loneSame.bill('hydro').status === 'PAID' && loneSame.bill('hydro').actual === 134,
    'a lone 134 payment on the due date settles Paid at 134', desc(loneSame.bill('hydro')));
  const exact = run([HYDRO], [debit('2026-10-14', 90, 'Invented hydro')]);
  ok(exact.bill('hydro') && exact.bill('hydro').status === 'PAID' && exact.bill('hydro').actual === 90 && exact.budget('other') === 0,
    'a 90 payment two days late still settles the bill at 90 (D12, +-2 days)', `${desc(exact.bill('hydro'))} ${exact.budget('other')}`);
}
{
  // Two bills from one biller, paid the same day at their own amounts.
  const A = { id: 'pa', label: 'Invented plan A', amount: 50, frequency: 'monthly', day: 12, confidence: 'confirmed',
    payee: 'Invented biller' };
  const B = { ...A, id: 'pb', label: 'Invented plan B', amount: 120 };
  const res = run([A, B], [debit('2026-10-12', 50, 'Invented biller'), debit('2026-10-12', 120, 'Invented biller')]);
  ok(res.bill('pa') && res.bill('pa').status === 'PAID' && res.bill('pa').actual === 50,
    'the 50 payment settles plan A (the 120 is inconsistent with a 50 bill)', desc(res.bill('pa')));
  ok(res.bill('pb') && res.bill('pb').status === 'PAID' && res.bill('pb').actual === 120,
    'the 120 payment settles plan B (Paid at 120; each bill takes its own amount)', desc(res.bill('pb')));
  ok(res.budget('other') === 0 && res.bad === 830, 'Other 0 and balance 830 = 1,400 - 50 - 120 - 400 (was 170 and 660)',
    `${res.budget('other')} ${res.bad}`);
}

console.log('Self-check: consecutive months, a single payment, a fixed input run twice');
{
  // The October pair adds up to October's bill; November's single payment settles November only.
  const res = run([{ ...BIG }], [debit('2026-10-12', 200, 'Invented biller'), debit('2026-10-12', 200, 'Invented biller'),
    debit('2026-11-12', 400, 'Invented biller')], '2026-11-14');
  const nov = res.debits.find(t => t.date === '2026-11-12');
  ok(nov && nov.representedBill === true && !nov.nearDueBillCandidate, 'November\'s single 400 settles November',
    JSON.stringify(nov && { rb: nov.representedBill, nd: nov.nearDueBillCandidate }));
  const oct = res.debits.filter(t => t.date === '2026-10-12');
  ok(oct.length === 2 && oct.every(t => t.representedBill === true && !t.nearDueBillCandidate)
    && res.represented('big').every(claim => claim.date !== '2026-11-12' || (claim.transactionIds || [claim.transactionId]).every(id => !oct.some(t => t.id === id))),
    'the October pair pays October only, never November', JSON.stringify(res.represented('big')));
}
{
  const res = run([{ ...BIG }], [debit('2026-10-12', 400, 'Invented biller')]);
  ok(res.bill('big') && res.bill('big').status === 'PAID' && res.held('big').length === 0,
    'a single same-day 400 payment still settles Paid', desc(res.bill('big')));
}
{
  const txs = [debit('2026-10-12', 400, 'Invented biller'), debit('2026-10-12', 35, 'Invented biller')];
  const before = JSON.stringify(txs);
  const one = run([{ ...BIG }], txs);
  const two = run([{ ...BIG }], txs);
  // The harness mints a fresh provider id for each payroll row, so the
  // coverage reference (a hash of that id) is left out of the comparison.
  const stable = res => JSON.stringify({ txs: res.packet.transactions.map(({ coverageRef, ...rest }) => rest),
    represented: res.packet.representedActuals });
  ok(stable(one) === stable(two) && one.bad === two.bad,
    'the same input observed twice gives the same transactions, settlements and balance');
  ok(JSON.stringify(txs) === before, 'the input transactions are not mutated');
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll bill-match amount and ambiguity checks pass.');
