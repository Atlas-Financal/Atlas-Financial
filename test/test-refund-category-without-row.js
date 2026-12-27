'use strict';
/* #2591 (with #2547, #2584): money back in a category without a row of its own in the plan. The purchase comes off Surplus in Other spending, so
 * its posted return comes back there, if it fits whole into what was bought before it in the same category (by its id, never its name) on the same account.
 * Invented household, by hand: pay 2,000, hydro 120, groceries 200 (the whole plan), minimum 15: Dec 4 to 17 is 1,665 before the rows of a case.
 * Each case is read on the running page, the finished page, and as saved by the timer and by a refresh.
 * `node test/test-refund-category-without-row.js [case...]` */
const path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' } ] };
const ROOT = path.join(__dirname, '..');
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require(path.join(ROOT, 'scripts/scoped-card-admission'));
const driver = require('./lib/refresh-household/driver')(ROOT, { identity });
const START = '2026-11-06', PAID = 'Credit Card Payment', CLUB = 'Invented Club';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { cashback: 2002, travelvisa: 2001, tdcc: 2003, heloc: 2004, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, [PAID]: 515, [CLUB]: 516, 'Invented food': 517, misc: 518, misc2: 519, club2: 520 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit' }))] });
// Two pairs of categories share a name and differ only by their id; the first pair counts in the totals, the second does not.
const NAMED = { misc: 'Invented Misc', misc2: 'Invented Misc', club2: CLUB }, OUTSIDE = ['Transfer', PAID, CLUB, 'club2'];
const MINIMUMS = [['T-min', 'cashback', 10, 15], ['N-min', 'triangle', 20, 12], ['U-min', 'mbna', 24, 10]];
let expected = [];
const household = (open, payDownOnly) => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: id === 'heloc' ? 'Interest-only revolving' : 'Revolving', secured: id === 'heloc', balance: 500, pending: 0,
    rate: 0, limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: open[id], evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 2000, confidence: 'confirmed' }, ...expected],
    bills: [{ id: 'hydro', label: 'Invented Hydro Co', amount: 120, day: 11, payee: 'Invented Hydro Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }],
    obligations: MINIMUMS.map(([id, debtId, day, amount]) => ({ id, label: 'Invented ' + id, debtId, effect: 'payment', frequency: 'monthly', day, amount, confidence: 'confirmed', payingAccount: 'chequing-a' })),
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly, opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Groceries', 'Invented food'] }] } } });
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
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name: NAMED[name] || name, is_income: name === 'Payroll', exclude_from_totals: OUTSIDE.includes(name),
    exclude_from_budget: false, archived: false, is_group: false })),
  accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open[id] - moved(seen, id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(seen, id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: seen.map(r => ({ id: r.id, ...(r.group ? { group_parent_id: r.group } : {}), ...(r.head ? { id: r.head, is_group_parent: true } : {}), date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
    plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: r.pending === true, ...(r.group ? {} : { group_parent_id: null }), status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}
const PERIOD = { start: '2026-12-04', end: '2026-12-17', day: '2026-12-18' };
const closes = s => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === PERIOD.start).map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
// The running figure of Dec 16, then what the timer and a refresh each saved, and what the page shows once the period is over.
async function read(rows) {
  const all = [...EVERY, ...LAST, ...rows], open = { 'chequing-a': 9000, 'chequing-b': 3000, savings: 3000 };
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
const buy = (acct, amount, cat = 'misc', on = '09') => row(acct, day(on), amount, 'Invented Shop', cat);
const back = (acct, amount, cat = 'misc', on = '12') => buy(acct, -amount, cat, on);
const rebate = amount => [{ id: 'rebate', label: 'Invented rebate', frequency: 'once', date: day('12'), amount, confidence: 'confirmed', incomeClass: 'other' }];
const machine = amount => row('chequing-a', day('12'), -amount, 'TD ATM DEP 100001', 'misc');
const CASES = { // rows, by hand, expected income, what both savers keep if not that figure
  cash: [[buy('chequing-a', 200), back('chequing-a', 200)], 1665],
  card: [[buy('travelvisa', 200), back('travelvisa', 200)], 1665],
  outside: [[buy('chequing-a', 200, CLUB), back('chequing-a', 200, CLUB)], 1665],
  outsidecard: [[buy('travelvisa', 200, CLUB), back('travelvisa', 200, CLUB)], 1665],
  // The same with the 60 of another purchase beside it, and on the card whose minimum of 15 is paid from Bills in the period.
  beside: [[buy('travelvisa', 200), back('travelvisa', 200), buy('travelvisa', 60, 'misc2')], 1605],
  minimum: [[buy('cashback', 200), back('cashback', 200)], 1665],
  // Kept: 200 - 80 = 120, and 200 - 40 - 35 = 125.
  part: [[buy('chequing-a', 200), back('chequing-a', 80)], 1545],
  two: [[buy('travelvisa', 200), back('travelvisa', 40), back('travelvisa', 35, 'misc', '13')], 1540],
  // OPEN QUESTION, no rule on record: 50 bought, 80 back. The 30 over could lower other spending (1,665 + 30 = 1,695) or go nowhere (1,665).
  // Until the owner decides, the figure stays as it was before #2591: none of the 80 comes back, 1,665 - 50 = 1,615.
  over: [[buy('chequing-a', 50), back('chequing-a', 80)], 1615],
  overcard: [[buy('travelvisa', 50), back('travelvisa', 80)], 1615],
  overlinked: [[row('chequing-a', day('12'), -30, 'Invented Shop', 'misc', { head: 880001 }), { ...buy('chequing-a', 50), group: 880001 }, { ...back('chequing-a', 80), group: 880001 }], 1615],
  linked: [[row('chequing-a', day('12'), 120, 'Invented Shop', 'misc', { head: 880001 }), { ...buy('chequing-a', 200), group: 880001 }, { ...back('chequing-a', 80), group: 880001 }], 1545],
  // Not back yet, or back in the next period: the 200 are still gone.
  pending: [[buy('chequing-a', 200), wait(back('chequing-a', 200, 'misc', '15'))], 1465],
  later: [[buy('chequing-a', 200), back('chequing-a', 200, 'misc', '18')], 1465],
  // Tied to no purchase: another category (also one of the same name), another account, no purchase before it.
  samename: [[buy('chequing-a', 200), back('chequing-a', 200, 'misc2')], 1465],
  sameoutside: [[buy('chequing-a', 200, CLUB), back('chequing-a', 200, 'club2')], 1465],
  othercard: [[buy('travelvisa', 200), ...sent('travelvisa', day('11'), 200), back('cashback', 40)], 1465],
  before: [[back('chequing-a', 200, 'misc', '08'), buy('chequing-a', 200)], 1465],
  alone: [[back('chequing-a', 200)], 1665],
  // One deposit does one thing: it is the expected rebate, 1,665 + 200 - 200 and 1,665 + 80 - 200, so it returns no purchase.
  rebate: [[buy('chequing-a', 200), back('chequing-a', 200)], 1665, rebate(200)],
  rebatepart: [[buy('chequing-a', 200), back('chequing-a', 80)], 1545, rebate(80)],
  // Cash paid in at the machine is income, whatever category it is filed in: 1,665 + 47 - 247. The same beside 7 of card interest that is paid: 1,458.
  machine: [[buy('chequing-a', 247), machine(47)], 1465],
  machineinterest: [[buy('chequing-a', 247), machine(47), row('travelvisa', day('08'), 7, 'INTEREST CHARGES', 'misc'), ...sent('travelvisa', day('15'), 7)], 1458],
  // Beside it a real return of 20 comes back, also in the same category: 1,665 + 47 - 247 + 20.
  machineback: [[buy('chequing-a', 247), machine(47), back('chequing-a', 20, 'misc', '13')], 1485],
  // The receipt of a monthly income, not linked to it: the 47 are counted there as planned, so 1,665 + 47 - 247. Nothing is saved until it is linked.
  monthly: [[buy('chequing-a', 247), row('chequing-a', day('12'), -47, 'Invented Side Job', 'misc')], 1465, [{ ...rebate(47)[0], frequency: 'monthly', day: 12, date: undefined, payee: 'Invented Side Job' }], []],
  // A card credit is never that income: 1,665 + 47 still expected - 247 + 47. Not saved either while the 47 are open.
  monthlycard: [[buy('travelvisa', 247), back('travelvisa', 47)], 1512, [{ ...rebate(47)[0], frequency: 'monthly', day: 12, date: undefined, payee: 'Invented Side Job' }], []],
};
(async () => {
  await driver.ready;
  await read([]); // a process's very first reading can be dropped
  const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(CASES); let failed = 0;
  for (const name of names) {
    const [rows, want, income = [], kept = [want, want]] = CASES[name]; expected = income;
    const got = await read(rows), ok = JSON.stringify(got) === JSON.stringify([want, want, ...kept]);
    if (!ok) failed++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: running, finished, saved by the timer, saved by a refresh: ${got.map(x => x ?? 'a dash').join(', ')}; expected ${want}`);
  }
  driver.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.stack); process.exit(1); });
