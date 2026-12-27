'use strict';
/* #2615: cash taken out at the machine and put back the same day or the next, on the same account, is neither spending nor income, once per pair.
 * Invented household, by hand: pay 2,000, hydro 120, groceries 200 (the whole plan), minimum 15: Dec 4 to 17 is 2,000 - 120 - 200 - 15 = 1,665.
 * With no groceries bought the plan of 200 still comes off while the period runs (1,665) and nothing once it is over: 1,865.
 * Each case is read on the running page, the finished page, and as saved by the timer and by a refresh.
 * The ledger decides (OD-016): a withdrawal filed as spending, in any category, or linked to a bill is spent and cancels nothing.
 * `node test/test-cash-put-back.js [case...]` */
const path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit',
    lunchMoneyRecurringIds: ['7001'], lunchMoneyItemNames: ['Invented Hydro Co'] } ] };
const ROOT = path.join(__dirname, '..');
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require(path.join(ROOT, 'scripts/scoped-card-admission'));
const driver = require('./lib/refresh-household/driver')(ROOT, { identity });
const START = '2026-11-06', PAID = 'Credit Card Payment';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { cashback: 2002, travelvisa: 2001, tdcc: 2003, heloc: 2004, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, [PAID]: 515, 'Invented Misc': 518 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit' }))] });
const OUTSIDE = ['Transfer', PAID];
const MINIMUMS = [['T-min', 'cashback', 10, 15], ['N-min', 'triangle', 20, 12], ['U-min', 'mbna', 24, 10]];
const household = (open, payDownOnly) => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: id === 'heloc' ? 'Interest-only revolving' : 'Revolving', secured: id === 'heloc', balance: 500, pending: 0,
    rate: 0, limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: open[id], evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 2000, confidence: 'confirmed' }],
    bills: [{ id: 'hydro', label: 'Invented Hydro Co', amount: 120, day: 11, payee: 'Invented Hydro Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }],
    obligations: MINIMUMS.map(([id, debtId, day, amount]) => ({ id, label: 'Invented ' + id, debtId, effect: 'payment', frequency: 'monthly', day, amount, confidence: 'confirmed', payingAccount: 'chequing-a' })),
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly, opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
const bought = (acct, date, amount) => row(acct, date, amount, 'Invented Grocer', 'Groceries');
const NAME = { cashback: 'TD Cash Back Visa', travelvisa: 'Travel Visa', triangle: 'Triangle Mastercard', mbna: 'MBNA' }, BANK = { cashback: 'TV123 TFR-TO C/C', travelvisa: 'TV124 TFR-TO C/C', triangle: 'CAN TIRE MC', mbna: 'MBNA MASTERCARD' };
const sent = (card, date, amount, { from = 'chequing-a', note = 'card payment: ' + NAME[card], receipt = date, filed = 'Transfer' } = {}) => [
  row(from, date, amount, BANK[card], 'Transfer', note ? { notes: note } : {}), row(card, receipt, -amount, 'PAYMENT - THANK YOU', filed)];
const day = n => '2026-12-' + n;
const EVERY = [...['2026-11-06', '2026-11-20', day('04'), day('18'), '2027-01-01'].map(d => row('chequing-a', d, -2000, 'Invented Employer', 'Payroll')),
  ...['2026-11-09', '2026-11-23', day('07'), day('21')].map(d => bought('chequing-b', d, 200)),
  ...['11', '12'].flatMap(m => [row('chequing-a', `2026-${m}-11`, 120, 'Invented Hydro Co', 'Utilities'), ...sent('cashback', `2026-${m}-10`, 15), ...sent('triangle', `2026-${m}-20`, 12)]),
  ...sent('mbna', '2026-11-24', 10)], LAST = sent('mbna', day('24'), 10);
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
const moved = (rows, id) => rows.filter(r => r.acct === id && r.date >= START).reduce((sum, r) => sum + r.amount, 0);
function snapshot(rows, open, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: OUTSIDE.includes(name),
    exclude_from_budget: false, archived: false, is_group: false })),
  accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open[id] - moved(seen, id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(seen, id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: seen.map(r => ({ id: r.id, ...(r.group ? { group_parent_id: r.group } : {}), ...(r.head ? { id: r.head, is_group_parent: true } : {}), date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat] ?? null,
    plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: r.pending === true, ...(r.group ? {} : { group_parent_id: null }), status: 'reviewed', tag_ids: [], recurring_id: r.item ?? null, plaid_metadata: null })) };
}
const PERIOD = { start: '2026-12-04', end: '2026-12-17', day: '2026-12-18' };
const closes = s => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === PERIOD.start).map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
// The running figure of Dec 16, then what the timer and a refresh each saved, and what the page shows once the period is over.
async function read(rows, noGroceries, noHydro) {
  const all = [...EVERY.filter(r => !(noGroceries && r.cat === 'Groceries' && r.date === day('07')) && !(noHydro && r.cat === 'Utilities' && r.date === day('11'))), ...LAST, ...rows], open = { 'chequing-a': 9000, 'chequing-b': 3000, savings: 3000 };
  const step = (date, hour) => [household(open, []), at(date, hour).toISOString(), snapshot(all, open, date, hour)];
  const shown = data => driver.advise(data).payPeriodViews.find(v => v.start === PERIOD.start)?.stackSummary?.surplus?.amount ?? null;
  const [timed, pressed] = [driver.session(), driver.session()];
  const running = shown((await pressed.refresh(...step(day('16'), 12), 'ok', false)).data);
  for (const s of [timed, pressed]) await s.refresh(...step(PERIOD.end, 12), 'ok', false);
  await timed.timed(...step(PERIOD.day, 0), PERIOD);
  const finished = shown((await pressed.refresh(...step(PERIOD.day, 12))).data);
  return [running, finished, ...closes(timed), ...closes(pressed)];
}
const wait = r => ({ ...r, pending: true });
const out = (on, { amount = 100, acct = 'chequing-a', cat = null, ...more } = {}) => row(acct, day(on), amount, 'Invented ATM W/D', cat, more);
const back = (on, { amount = 100, acct = 'chequing-a', cat = null } = {}) => row(acct, day(on), -amount, 'Invented ATM DEP', cat);
const CASES = { // rows, by hand while running, by hand once over (finished page and both saves), no groceries bought
  same: [[out('14'), back('14')], 1665, 1665],
  sameunspent: [[out('14'), back('14')], 1665, 1865, true],
  next: [[out('14'), back('15')], 1665, 1665],
  nextunspent: [[out('14'), back('15')], 1665, 1865, true],
  filedtransfer: [[out('14', { cat: 'Transfer' }), back('14')], 1665, 1665],
  bothtransfer: [[out('14', { cat: 'Transfer' }), back('15', { cat: 'Transfer' })], 1665, 1665],
  // Filed as spending: the 100 was spent and the 100 paid in is other cash the household had. 2,000 - 120 - 15 - (200 + 100) = 1,565.
  filed: [[out('14', { cat: 'Groceries' }), back('14', { cat: 'Transfer' })], 1565, 1565],
  filedbackopen: [[out('14', { cat: 'Groceries' }), back('14')], 1565, 1565],
  filednoplan: [[out('14', { cat: 'Invented Misc' }), back('14', { cat: 'Transfer' })], 1565, 1565],
  // One filed and one open withdrawal, one deposit: the open one came back, the filed one was spent.
  filedandopen: [[out('14', { cat: 'Groceries' }), out('14'), back('14')], 1565, 1565],
  // A deposit filed in a category of spending is that category's money back, not the household's own cash: as before #2615.
  backfiled: [[out('14'), back('14', { cat: 'Groceries' })], 1665, 1665],
  // The withdrawal paid the hydro bill of 120 (its link and its verified note) and 120 of other cash came in the next day:
  // 2,000 + 120 - 120 - 15 - 200 = 1,785, whether the row is filed as Transfer or not at all.
  billtransfer: [[out('11', { amount: 120, cat: 'Transfer', item: 7001, notes: 'bill paid: Invented Hydro Co\nbill verified' }), back('12', { amount: 120 })], 1785, 1785, false, true],
  billopen: [[out('11', { amount: 120, item: 7001, notes: 'bill paid: Invented Hydro Co\nbill verified' }), back('12', { amount: 120 })], 1785, 1785, false, true],
  // One deposit, one withdrawal: two out and one back leaves 100 spent; two out and two back leaves nothing.
  twooutoneback: [[out('14'), out('14'), back('14')], 1565, 1565],
  twoouttwoback: [[out('13'), out('14'), back('14'), back('15')], 1665, 1665],
  // Spent cash stays spent, and a deposit with no withdrawal before it stays income.
  spent: [[out('14')], 1565, 1565],
  deposit: [[back('14')], 1765, 1765],
  // In doubt, so as before #2615: 100 (or 99) in and 100 spent, 1,665 + 100 - 100 with the groceries unspent.
  gap: [[out('10'), back('12')], 1765, 1865, true],
  before: [[back('13'), out('14')], 1765, 1865, true],
  otheramount: [[out('14'), back('15', { amount: 99 })], 1764, 1864, true],
  otheraccount: [[out('14'), back('15', { acct: 'chequing-b' })], 1765, 1865, true],
  pending: [[wait(out('14')), back('15')], 1665, 1665],
  moreback: [[out('14'), back('15'), back('15')], 1865, 1965, true],
  // Taken out on the last day and put back on payday: each period keeps the money that moved in it.
  payday: [[out('17'), back('18')], 1665, 1565],
};
(async () => {
  await driver.ready;
  await read([]); // a process's very first reading can be dropped
  const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(CASES); let failed = 0;
  for (const name of names) {
    const [rows, running, over, noGroceries, noHydro] = CASES[name];
    const got = await read(rows, noGroceries, noHydro), ok = JSON.stringify(got) === JSON.stringify([running, over, over, over]);
    if (!ok) failed++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: running, finished, saved by the timer, saved by a refresh: ${got.map(x => x ?? 'a dash').join(', ')}; expected ${running}, then ${over}`);
  }
  driver.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.stack); process.exit(1); });
