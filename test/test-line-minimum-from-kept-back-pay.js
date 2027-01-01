'use strict';
// The second pay lands in the earner's own pay account outside the household. That account pays the line of credit and only the rest
// is moved to Bills. The whole pay counts as income where it was deposited, so the payment is the household's: it settles the line's
// minimum and comes off once. Without exact proof everything stays as it was: the minimum open, nothing extra off.
//
// Invented hand, Dec 18 to 31: pay 2,003 + second pay 1,007 = 3,010; groceries 211, mortgage 317, line of credit minimum 293.
//   Paid 313 from the pay account, 694 moved to Bills:  3,010 - 211 - 317 - 313 = 2,169, running, finished and both saves.
//   Not proved: running holds the 293: 2,189. The same money must never read 2,482 (nothing off) or 1,876 (off twice).
//   Next period, Jan 1 to 14: 2,003 - 211 = 1,792 where no minimum falls in it.
const assert = require('node:assert/strict'), path = require('node:path');
const { test, before, after } = require('node:test');
process.env.REFRESH_HOUSEHOLD_START = '2026-12-04';
const root = path.join(__dirname, '..'), H = require('./lib/refresh-household/house'), createDriver = require('./lib/refresh-household/driver');
const at = (day, hour) => Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000;
const B = { start: '2026-12-04', end: '2026-12-17' }, P = { start: '2026-12-18', end: '2026-12-31' }, NEXT = '2027-01-01';
const PAYER = 'Invented Studio Payroll', OWN = 9901;
const identity = structuredClone(H.identity);
for (const rule of identity.rules) if (rule.eventId === 'mortgage-pay') rule.lunchMoneyItemNames = ['Invented mortgage'];
identity.rules.push({ eventId: 'amandaSalaryMonthEnd', direction: 'credit', atlasAccountId: 'chequing-a', transactionKind: 'transfer',
  settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 3,
  counterpartExternalId: 'invented-own', salaryReceiptPayeePatterns: [PAYER] });
const map = structuredClone(H.accountMap);
map.mappings.push({ providerAccountId: String(OWN), atlasRole: 'household-external', externalId: 'invented-own' });
const driver = createDriver(root, { identity });
driver.setMap(map);
before(() => driver.ready);
after(() => driver.close());

function canonical(minimums = [['2026-12-21', 293]]) {
  const data = H.canonical(), { plan } = data;
  plan.income = [{ ...plan.income[0], amount: 2003 },
    { id: 'amandaSalaryMonthEnd', label: 'Invented second pay', frequency: 'once', date: '2026-12-31', amount: 1007, confidence: 'confirmed' }];
  plan.budget.categories = plan.budget.categories.slice(0, 1).map(row => ({ ...row, plannedPayday: 211 }));
  plan.bills = []; plan.commitments = [];
  plan.obligations = [{ id: 'mortgage-pay', label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment', frequency: 'once', date: '2026-12-20',
    amount: 317, confidence: 'confirmed', payingAccount: 'chequing-a' },
  ...minimums.map(([date, amount], at) => ({ id: 'heloc-min' + (at || ''), label: 'HELOC minimum', debtId: 'heloc', effect: 'payment', frequency: 'once', date, amount,
    confidence: 'confirmed', payingAccount: 'chequing-a' }))];
  return data;
}
let id = 960000;
const row = (acct, date, amount, more = {}) => ({ id: ++id, acct, date, cents: Math.round(amount * 100), from: at(date, 7), cat: 'Groceries', payee: 'Invented Grocer', ...more });
const own = (date, amount, payee, more = {}) => row(null, date, amount, { cat: 'Transfer', payee, nobal: true, ...more, raw: { plaid_account_id: OWN, ...more.raw } });
const HOUSE = [...['2026-12-04', '2026-12-18', '2027-01-01'].map(date => row('chequing-a', date, -2003, { cat: 'Payroll', payee: 'Invented Employer' })),
  row('chequing-b', '2026-12-07', 211), row('chequing-b', '2026-12-21', 211), row('chequing-b', '2027-01-02', 211),
  row('chequing-a', '2026-12-20', 317, { cat: 'Mortgage', payee: 'Invented Lender', notes: 'bill paid: Invented mortgage' })];
const pay = (date = '2026-12-31', amount = 1007, more) => own(date, -amount, PAYER, { cat: 'Payroll', ...more });
const move = (amount, date = '2026-12-31', ref = 'AB931') => [own(date, amount, ref + ' TFR-TO 1234567'), row('chequing-a', date, -amount, { cat: 'Transfer', payee: ref + ' TFR-FR 7654321' })];
const paid = (amount = 313, date = '2026-12-28', more) => own(date, amount, 'Invented line payment', more);
const receipt = (amount = 313, date = '2026-12-29', more) => row('heloc', date, -amount, { cat: 'Transfer', payee: 'CD213 TFR-FR 1112223', ...more });

function shot(rows, clock) {
  const s = H.snapshot(rows, clock);
  s.accounts.push({ id: OWN, name: 'Invented own account', display_name: 'Invented own account', institution_name: 'Invented Bank', type: 'depository',
    subtype: 'checking', currency: 'cad', balance: '500.0000', balance_as_of: H.iso(clock), plaid_last_successful_update: H.iso(clock), status: 'active' });
  return s;
}
const saved = session => session.rows.map(entry => JSON.parse(entry.record).content)
  .filter(content => content.kind === 'closing' && content.period.start === P.start && content.sourceCompleteness?.status === 'complete')
  .map(content => content.publication.closeStackSurplus?.amount);
function shows(result) {
  const views = driver.advise(result.data).payPeriodViews, of = start => views.find(view => view.start === start)?.stackSummary?.surplus?.amount ?? null;
  return [of(P.start), of(NEXT)];
}
async function play(extra, minimums) {
  const rows = HOUSE.concat(extra), args = (day, hour) => { const clock = at(day, hour); return [canonical(minimums), H.iso(clock), shot(rows, clock - 60000)]; };
  const press = driver.session(), timer = driver.session();
  for (const session of [press, timer]) {
    await session.refresh(...args(B.end, 12), 'ok', false);
    await session.refresh(...args(P.start, 13), 'ok', false);
  }
  const running = shows(await press.refresh(...args(P.end, 21), 'ok', false));
  await timer.refresh(...args(P.end, 21), 'ok', false);
  const finished = shows(await press.refresh(...args(NEXT, 12)));
  await timer.timed(...args(NEXT, 13), P);
  return { running: running[0], finished: finished[0], next: finished[1], saved: [saved(press), saved(timer)] };
}
const RIGHT = { running: 2169, finished: 2169, next: 1792, saved: [[2169], [2169]] };
// Not proved: the minimum stays held, the period is not saved, and the next one holds the unpaid 293 again until it is: 1,792 - 293 (card rule, sentence 7).
const AS_BEFORE = { running: 2189, finished: 2189, next: 1499, saved: [[], []] };
const KEPT = [pay(), ...move(694)];
const cases = [
  ['the exact pair settles the minimum and comes off once', [...KEPT, paid(), receipt()], RIGHT],
  ['another 15 kept back beside it changes nothing', [pay(), ...move(679), paid(), receipt()], RIGHT],
  ['exactly the minimum: 3,010 - 211 - 317 - 293', [pay(), ...move(714), paid(293), receipt(293)],
    { running: 2189, finished: 2189, next: 1792, saved: [[2189], [2189]] }],
  // The whole pay went to Bills and Bills paid the earner back: that debit is the line's payment, as before. Never both.
  ['the whole pay moved, Bills repays with a note', [pay(), ...move(1007), paid(), receipt(),
    row('chequing-a', '2026-12-31', 313, { cat: 'Transfer', payee: 'EF555 TFR-TO 1234567', notes: 'card payment: HELOC' }), own('2026-12-31', -313, 'EF555 TFR-FR 7654321')], RIGHT],
  ['no receipt on the line', [...KEPT, paid()], AS_BEFORE],
  ['a receipt of another amount', [...KEPT, paid(), receipt(312.99)], AS_BEFORE],
  ['two debits of the amount', [...KEPT, paid(), paid(), receipt()], AS_BEFORE],
  ['two receipts of the amount', [...KEPT, paid(), receipt(), receipt()], AS_BEFORE],
  ['a debit of the same amount from Weekly beside it', [...KEPT, paid(), receipt(), row('chequing-b', '2026-12-29', 313, { cat: 'Transfer', payee: 'Invented move' })],
    { ...AS_BEFORE, running: 1876, finished: 1876 }], // that 313 is money out of Weekly: 2,189 - 313
  ['the payment came back', [...KEPT, paid(), receipt(), own('2026-12-31', -313, 'Invented line payment returned')], AS_BEFORE],
  ['the receipt is still pending', [...KEPT, paid(), receipt(313, '2026-12-29', { pending: true })], null],
  ['the debit is still pending', [...KEPT, paid(313, '2026-12-28', { pending: true }), receipt()], null],
  ['paid in the period before', [...KEPT, paid(313, '2026-12-17'), receipt(313, '2026-12-17')], AS_BEFORE],
  ['the receipt lands in the next period', [...KEPT, paid(313, '2026-12-31'), receipt(313, '2027-01-01')], AS_BEFORE],
  ['the pay is not known in the pay account', [...move(694), paid(), receipt()], AS_BEFORE],
  ['nothing of the pay moved to Bills yet', [pay(), paid(), receipt()], AS_BEFORE],
  ['too much moved for the payment to be out of the pay', [pay(), ...move(704), paid(), receipt()], AS_BEFORE],
  ['the debit names a card', [...KEPT, paid(313, '2026-12-28', { notes: 'card payment: Travel Visa' }), receipt()], AS_BEFORE],
  // The bank's own text names where the money went: a card. The amount alone never makes it the line's payment.
  ['the bank text of the debit names another card', [...KEPT, own('2026-12-28', 313, 'MBNA M/C A1B2C3'), receipt()], AS_BEFORE],
  ['the bank text of the debit is a transfer to a card', [...KEPT, own('2026-12-28', 313, 'AB123 TFR-TO C/C'), receipt()], AS_BEFORE],
  ['two bank references that disagree', [...KEPT, own('2026-12-28', 313, 'ZZ111 TFR-TO 1112223'), receipt()], AS_BEFORE],
];
// The money leaves once, in its own period, whether or not one minimum there takes it. Each figure is also what the same 313 paid from
// Bills shows, in the same household: that second play stands beside it. 3,010 - 211 - 317 - 313 = 2,169.
const fromBills = [pay(), ...move(1007), row('chequing-a', '2026-12-28', 313, { cat: 'Transfer', payee: 'GH777 TFR-TO 1112223', notes: 'card payment: HELOC' }),
  receipt(313, '2026-12-29', { payee: 'GH777 TFR-FR 1112223' })];
const NOW = '2026-12-21', LATER = '2027-01-05';
// Money back to Bills noted for the line: its direction is not settled, so the line's payments of that period cannot be read.
const unread = row('chequing-a', '2026-12-22', -43, { cat: 'Transfer', payee: 'KL444 TFR-FR 1112223', notes: 'card payment: HELOC' });
const places = [
  // Paid early: the 313 are off where they left, and the next period does not hold that minimum again (card rule; it was 1,499, #2588).
  ['the minimum is due in the next period', [[LATER, 293]], [], RIGHT],
  // The 313 meet the one of now; the later one is held: 2,003 - 211 - 293.
  ['a minimum now and the next one later', [[NOW, 293], [LATER, 293]], [], { ...RIGHT, next: 1499 }],
  ['no minimum planned', [], [], RIGHT],
  // Two minimums, 390 together: the 313 meet that much of them, the rest stays held. 3,010 - 211 - 317 - 390.
  ['two minimums in the period', [[NOW, 293], ['2026-12-28', 97]], [], { running: 2092, finished: 2092, next: 1792, saved: [[], []] }],
  // The payment left, whatever else cannot be read: off once. Nothing is saved.
  ['the payments of the line cannot be read', [[NOW, 293]], [unread], { running: 2169, finished: 2169, next: 1792, saved: [[], []] }],
  ['they cannot be read, the minimum is due later', [[LATER, 293]], [unread], RIGHT],
];
for (const [label, minimums, more, expected] of places) test('comes off once: ' + label, async () => {
  assert.deepEqual(await play([...KEPT, paid(), receipt(), ...more], minimums), expected, 'from the pay account');
  assert.deepEqual(await play([...fromBills, ...more], minimums), expected, 'from Bills');
});
for (const [label, rows, expected] of cases) test(label, async () => {
  const shown = await play(rows);
  if (expected) assert.deepEqual(shown, expected);
  else assert.deepEqual([shown.running === 2189, shown.finished === 2189, shown.saved], [true, true, [[], []]], JSON.stringify(shown));
});
