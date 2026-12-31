'use strict';
/* Money that left the household in a category the ledger leaves out of its totals. It bought or paid something all the same, so it comes off
 * Surplus once (OD-072); a transfer between the household's own accounts, a bill and a card payment in such a category count as they always do. A debit still pending counts as well.
 * Through the real refresh, by both saves, each into its own archive. Invented household, by hand. Pay 2,000; hydro 120; groceries 200 in cash;
 * minimum 15 from Bills: Dec 4 to 17 is 2,000 - 120 - 200 - 15 = 1,665, and 1,465 with 200 spent in that category.
 * `node test/test-category-outside-totals.js [case...]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' } ] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const START = '2026-11-06', PAID = 'Credit Card Payment', CLUB = 'Invented Club';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { cashback: 2002, travelvisa: 2001, tdcc: 2003, heloc: 2004, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, [PAID]: 515, [CLUB]: 516, 'Invented food': 517 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit' }))] });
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
let leftOut = true;
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
const moved = (rows, id) => rows.filter(r => r.acct === id && r.date >= START).reduce((sum, r) => sum + r.amount, 0);
function snapshot(rows, open, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: ['Transfer', PAID].includes(name) || [CLUB, 'Invented food'].includes(name) && leftOut,
    exclude_from_budget: false, archived: false, is_group: false })),
  accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open[id] - moved(seen, id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(seen, id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
    plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: r.pending === true, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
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
  // A pending row is waited for (#2781). It posts the next day, and that is what both save.
  if (rows.some(r => r.pending)) {
    if (closes(timed).length || closes(pressed).length) return ['saved before the bank had decided'];
    for (const r of rows) all[all.indexOf(r)] = { ...r, pending: false };
    await timed.timed(...step(day('19'), 0), PERIOD);
    await pressed.refresh(...step(day('19'), 12));
  }
  return [running, finished, ...closes(timed), ...closes(pressed)];
}
const wait = r => ({ ...r, pending: true }), FOOD = 'Invented food';
const club = (acct, amount, date = day('09'), payee = 'Invented Club House') => row(acct, date, amount, payee, CLUB);
const filed = rows => rows.map(r => ({ ...r, cat: CLUB }));
const moved2 = (from, to) => [club(from, 200, day('09'), 'AB987 TFR-TO ACCT'), club(to, -200, day('09'), 'AB987 TFR-FR ACCT')];
const CASES = { // rows, by hand
  bills: [[club('chequing-a', 200)], 1465], weekly: [[club('chequing-b', 200)], 1465], counted: [[club('chequing-a', 200)], 1465],
  between: [moved2('chequing-a', 'chequing-b'), 1665], tosavings: [moved2('chequing-a', 'savings'), 1665],
  // Still pending, it left all the same, as in any category; and what came back into a category inside the totals.
  pend: [[wait(club('chequing-a', 200, day('15')))], 1465], pendw: [[wait(club('chequing-b', 200, day('15')))], 1465], pendin: [[wait(club('chequing-a', 200, day('15')))], 1465],
  // The pending credit releases nothing in the running/finished display. The same dated refund has posted before either saver can close.
  backpend: [[club('chequing-a', 200), wait(club('chequing-a', -200, day('15')))], [1465, 1465, 1665, 1665]],
  // Money back that has posted lowers a category with its own row in the plan, outside the totals as inside.
  rowback: [[row('chequing-a', day('09'), 200, 'Invented Grocer', FOOD), row('chequing-a', day('12'), -200, 'Invented Grocer', FOOD)], 1665], rowin: [[row('chequing-a', day('09'), 200, 'Invented Grocer', FOOD), row('chequing-a', day('12'), -200, 'Invented Grocer', FOOD)], 1665],
  hydro: [[], 1665], card: [[club('travelvisa', 200)], 1465],
  // A category without a row there, outside the totals or inside (backin). RE-POINT (#2591): by hand 1,665, the 200 came back. It read 1,465.
  backin: [[club('chequing-a', 200), club('chequing-a', -200, day('12'))], 1665],
  back: [[club('chequing-a', 200), club('chequing-a', -200, day('12'))], 1665],
  cardback: [[club('travelvisa', 200), club('travelvisa', -200, day('12'))], 1665],
  cardpay: [[bought('travelvisa', day('09'), 60), ...filed(sent('travelvisa', day('11'), 60))], 1605],
};
(async () => {
  await driver.ready;
  await read([]); // a process's very first reading can be dropped
  const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(CASES); let failed = 0;
  for (const name of names) {
    const [rows, want] = CASES[name], hydro = EVERY.find(r => r.date === day('11') && r.payee === 'Invented Hydro Co');
    leftOut = !['counted', 'pendin', 'backin', 'rowin'].includes(name); hydro.cat = name === 'hydro' ? CLUB : 'Utilities';
    const expected = Array.isArray(want) ? want : [want, want, want, want];
    const got = await read(rows), ok = JSON.stringify(got) === JSON.stringify(expected);
    if (!ok) failed++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: running, finished, saved by the timer, saved by a refresh: ${got.map(x => x ?? 'a dash').join(', ')}; expected ${want}`);
  }
  driver.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.stack); process.exit(1); });
