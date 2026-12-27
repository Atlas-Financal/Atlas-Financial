'use strict';
/* A card payment that names no card and that the bank still shows as pending (#2528). The money has left Bills all the same, so it comes off Surplus
 * from the first day, once, as its posted copy does: no card shows it, no minimum is released. A finished period is saved only when the row has posted
 * or gone. Through the real refresh, by both saves, each into its own archive. Invented household, by hand:
 * pay 2,000; hydro 120; 200 bought in cash, 200 planned; minimum 15: 1,665. With 137 to a card nobody named: 1,528. The next period: 2,000 - 200 - 12 - 10 = 1,778.
 * `node test/test-pending-payment-without-card.js [case...]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' } ] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const { loadStackPage } = require('./lib/budget-page-harness');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const START = '2026-11-06', PAID = 'Credit Card Payment';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { cashback: 2002, travelvisa: 2001, tdcc: 2003, heloc: 2004, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, [PAID]: 515 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit' }))] });
const MINIMUMS = [['T-min', 'cashback', 10, 15], ['N-min', 'triangle', 20, 12], ['U-min', 'mbna', 24, 10]];
let triangleDue = 20;
const household = (open, payDownOnly) => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: id === 'heloc' ? 'Interest-only revolving' : 'Revolving', secured: id === 'heloc', balance: 500, pending: 0,
    rate: 0, limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: open[id], evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 2000, confidence: 'confirmed' }],
    bills: [{ id: 'hydro', label: 'Invented Hydro Co', amount: 120, day: 11, payee: 'Invented Hydro Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }],
    obligations: MINIMUMS.map(([id, debtId, day, amount]) => ({ id, label: 'Invented ' + id, debtId, effect: 'payment', frequency: 'monthly', day: debtId === 'triangle' ? triangleDue : day, amount, confidence: 'confirmed', payingAccount: 'chequing-a' })),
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
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day && !(day >= r.gone) && !(day < r.from));
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: ['Transfer', PAID].includes(name) ,
    exclude_from_budget: false, archived: false, is_group: false })),
  accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open[id] - moved(seen, id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(seen, id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
    plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: r.pending === true, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: r.plaid ? {
    transaction_id: r.plaid, pending_transaction_id: r.pplaid || null, pending: r.pending === true } : null })) };
}
const PERIOD = { start: '2026-12-04', end: '2026-12-17', day: '2026-12-18' };
const closes = (s, start = PERIOD.start) => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === start).map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
// The running figures of Dec 15 and 16; then on Dec 18 and 19 what the page shows for the finished period, and what the timer and a refresh have saved; the page
// on Dec 23. Last, the next period on Dec 19 and 23.
async function read(rows, drop = () => false, cards = ['cashback']) {
  const all = [...EVERY.filter(r => !drop(r)), ...LAST, ...rows], open = { 'chequing-a': 9000, 'chequing-b': 3000, savings: 3000 };
  const step = (date, hour) => [household(open, []), at(date, hour).toISOString(), snapshot(all, open, date, hour)];
  const view = (data, start) => driver.advise(data).payPeriodViews.find(v => v.start === start)?.stackSummary;
  const shown = data => view(data, PERIOD.start)?.surplus?.amount ?? null;
  const [timed, pressed] = [driver.session(), driver.session()], out = [], next = [];
  for (const date of [day('15'), day('16')]) {
    const { data } = await pressed.refresh(...step(date, 12), 'ok', false);
    out.push(shown(data));
    // Balance After Deductions says the same, and no card's row shows the payment.
    const running = driver.advise(data).payPeriodViews.find(v => v.start === PERIOD.start);
    if (out.at(-1) !== null) assert.equal(running.balanceAfterDeductions, out.at(-1), 'Balance After Deductions');
    if (rows.length) assert.deepEqual(running.stackSummary.credit.lines.filter(l => l.creditRow?.paid > 0).map(l => l.id), cards, 'cards that show a payment');
  }
  for (const s of [timed, pressed]) await s.refresh(...step(PERIOD.end, 12), 'ok', false);
  for (const date of [PERIOD.day, day('19')]) {
    await timed.timed(...step(date, 0), PERIOD);
    const { data } = await pressed.refresh(...step(date, 12));
    out.push(shown(data), closes(timed).join() || 'waits', closes(pressed).join() || 'waits');
    if (date !== PERIOD.day) next.push(view(data, PERIOD.day)?.surplus?.amount ?? null);
  }
  const { data } = await pressed.refresh(...step(day('23'), 14));
  return [...out, shown(data), ...next, view(data, PERIOD.day)?.surplus?.amount ?? null];
}
const pay = (date, more, amount = 137) => row('chequing-a', day(date), amount, 'TV125 TFR-TO C/C', 'Transfer', more), PENDING = { pending: true };
const W = 'waits', N = 1778, all = (now, ended = now) => [now, now, ...Array(7).fill(ended), N, N], waits = (now, last = now) => [now, now, now, W, W, now, W, W, last, N, N];
const left = () => [1528, 1528, 1528, W, W, 1665, W, W, 1665, N, N];
const until = (d, more) => ({ ...PENDING, gone: day(d), ...more }), on = (acct, r) => ({ ...r, acct }), named = (more, amount = 12) => ({ ...pay('15', more, amount), payee: 'CAN TIRE MC' });
const CASES = { // rows; Dec 15 and 16; page, timer, refresh on Dec 18; the same on Dec 19; page on Dec 23; the next period on Dec 19 and 23, by hand
  none: [[], all(1665)], posted: [[pay('11')], all(1528)], pend: [[pay('15', PENDING)], waits(1528)],
  // Posted on Dec 19 under a new id. With no common id the saves wait on, as for an e-transfer; with one they save it, once.
  late: [[pay('15', until('19')), pay('15', { from: day('19') })], waits(1528)],
  latel: [[pay('15', until('19', { plaid: 'h' })), pay('15', { from: day('19'), plaid: 'p', pplaid: 'h' })], [1528, 1528, 1528, W, W, 1528, 1528, 1528, 1528, N, N]],
  landsl: [[pay('15', until('17', { plaid: 'h' })), pay('17', { plaid: 'p', pplaid: 'h' })], all(1528)],
  // Vanished: nothing left Bills. Never saved with it; the page lets go of it at once.
  drops: [[pay('15', until('17'))], [1528, 1528, 1665, 1665, W, 1665, 1665, W, 1665, N, N]], gone: [[pay('15', until('19'))], left()],
  two: [[pay('15', PENDING), pay('15', PENDING)], waits(1391)], both: [[pay('14'), pay('15', PENDING)], waits(1391)], six: [[pay('15', PENDING), pay('15', PENDING, 60)], waits(1468)],
  // Pending on Dec 16, posted on Dec 19: this period has it while it is pending, the next one from its posted day (1,778 - 137 = 1,641), and the two
  // together lose 137 once, with a common id or without. Without one only the save waits on.
  next: [[pay('16', until('19', { plaid: 'h' })), pay('19', { from: day('19'), plaid: 'p', pplaid: 'h' })], [1665, 1528, 1528, W, W, 1665, 1665, 1665, 1665, 1641, 1641]],
  nextn: [[pay('16', until('19')), pay('19', { from: day('19') })], [1665, 1528, 1528, W, W, 1665, W, W, 1665, 1641, 1641]],
  // A real purchase of the same amount goes past the pot of 200 and counts as well.
  buy: [[bought('chequing-a', day('15'), 137), pay('15', PENDING)], waits(1391)],
  // The minimum of 15 is not paid: it stays held beside the payment nobody named.
  held: [[pay('15', PENDING)], waits(1528), r => r.date === day('10'), []],
  // Interest of 9 on a card; the payment is not taken for it.
  interest: [[row('travelvisa', day('14'), 9, 'INTEREST CHARGES'), pay('15', PENDING)], waits(1519)],
  // One card alone received that amount: its purchase of 137 is in the pot already, and the payment is no second one.
  received: [[bought('travelvisa', day('09'), 137), pay('15', PENDING), row('travelvisa', day('15'), -137, 'PAYMENT - THANK YOU')], waits(1528)],
  filed: [[{ ...pay('15', PENDING), cat: 'Groceries' }], waits(1528)],
  // The bank's own text names a card whose minimum of the month was paid before: 12 more left Bills.
  text: [[named(PENDING)], [...waits(1653).slice(0, 9), 1790, 1790], r => r.date === day('20'), undefined, 16],
  // That minimum is due on Dec 16 and open: it is held already, and the payment is inside it (Amendment 3.8). The next period then holds only 10.
  inside: [[named(PENDING)], [...waits(1653).slice(0, 9), 1790, 1790], r => r.acct === 'triangle' || r.payee === 'CAN TIRE MC', undefined, 16],
  // Two of them: the minimum of 12 holds one, the other left Bills as well.
  twice: [[named(PENDING), named(PENDING)], [...waits(1641).slice(0, 9), 1790, 1790], r => r.acct === 'triangle' || r.payee === 'CAN TIRE MC', undefined, 16],
  // Known for a card payment by its category alone, and gone on Dec 19; and one whose note names no card there is.
  category: [[{ ...pay('15', until('19')), payee: 'INVENTED PAYEE 9', cat: PAID }], left()], note: [[pay('15', { ...PENDING, notes: 'card payment: the blue one' })], waits(1528)],
  // Never this plan's cash (Amendment 3.11).
  savings: [[on('savings', pay('15', PENDING))], all(1665)],
};
// Over the payday of Jan 1, by hand: Dec 18 to 31 is 1,778, with the 137 it is 1,641; Jan 1 to 14 is 2,000 - 200 - 120 - 15 = 1,665, with it 1,528.
// Seen pending on Dec 30; from Jan 4 the bank has it posted, with a common id or without, or not at all. On Dec 31 the running page; then on each day what
// the page shows for December, what the timer and a refresh have saved of it, and what the page shows for January. With no common id a save waits until
// the row has been gone for 24 hours: the refresh of Jan 5 at noon is the first, the timer's next try after it.
const NEXT = { start: '2026-12-18', end: '2026-12-31' }, JANUARY = '2027-01-01', DAYS = ['2027-01-01', '2027-01-04', '2027-01-05', '2027-01-07'];
const waiting = more => ({ ...pay('30', PENDING), gone: '2027-01-04', ...more }), posts = (date, more) => ({ ...pay('30'), date, from: '2027-01-04', ...more });
const link = [{ plaid: 'h' }, { plaid: 'p', pplaid: 'h' }], first = [1641, W, W, 1665];
// Last, on each day, December's Credit heading on the timer's server and on the other one.
const goes = [159, 159, 22, 22, 22, 22, 22, 22], stays = Array(8).fill(159);
const PAYDAY = {
  jan: [[waiting(link[0]), posts('2027-01-04', link[1])], [1641, ...first, ...Array(3).fill([1778, 1778, 1778, 1528]).flat(), ...goes]],
  jann: [[waiting(), posts('2027-01-04')], [1641, ...first, 1778, W, W, 1528, 1778, W, 1778, 1528, 1778, 1778, 1778, 1528, ...goes]],
  dec: [[waiting(link[0]), posts('2026-12-30', link[1])], [1641, ...first, ...Array(3).fill([1641, 1641, 1641, 1665]).flat(), ...stays]],
  decn: [[waiting(), posts('2026-12-30')], [1641, ...first, 1641, W, W, 1665, 1641, W, 1641, 1665, 1641, 1641, 1641, 1665, ...stays]],
  off: [[waiting()], [1641, ...first, 1778, W, W, 1665, 1778, W, 1778, 1665, 1778, 1778, 1778, 1665, ...goes]],
};
async function overPayday(rows) {
  const all = [...EVERY, ...LAST, ...rows], open = { 'chequing-a': 9000, 'chequing-b': 3000, savings: 3000 };
  const step = (date, hour) => [household(open, []), at(date, hour).toISOString(), snapshot(all, open, date, hour)];
  const shown = (data, start) => driver.advise(data).payPeriodViews.find(v => v.start === start)?.stackSummary?.surplus?.amount ?? null;
  // What the page's Credit heading says December was paid back: 12 and 10, with the 137 for as long as December's Surplus has it.
  const heading = async data => { const page = await loadStackPage({ data, periods: [] }); page.selectPeriod(NEXT.start);
    return Number(/paid back \/ spent this pay period<\/span>(?:<[^>]+>|\s)*\$([\d,]+)/.exec(page.blockHtml('credit'))?.[1].replace(',', '')); };
  const [timed, pressed] = [driver.session(), driver.session()], out = [], paid = [];
  for (const s of [timed, pressed]) { const { data } = await s.refresh(...step(NEXT.end, 12), 'ok', false); if (s === pressed) out.push(shown(data, NEXT.start)); }
  for (const date of DAYS) {
    // The timer's server is read by the household as well: that is how it learns what the page had shown.
    await timed.timed(...step(date, 0), NEXT);
    // Once it has saved December, its page reads that close from the archive.
    paid.push(await heading((await timed.refresh(...step(date, 11), 'ok', closes(timed, NEXT.start).length > 0)).data));
    const { data } = await pressed.refresh(...step(date, 12));
    out.push(shown(data, NEXT.start), closes(timed, NEXT.start).join() || W, closes(pressed, NEXT.start).join() || W, shown(data, JANUARY));
    paid.push(await heading(data));
  }
  return [...out, ...paid];
}
(async () => {
  await driver.ready;
  await read([]); // a process's very first reading can be dropped
  const names = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(CASES), ...Object.keys(PAYDAY)]; let failed = 0;
  for (const name of names) {
    const [rows, want, drop, cards, due = 20] = CASES[name] || PAYDAY[name];
    triangleDue = due;
    const got = await (CASES[name] ? read(rows, drop, cards) : overPayday(rows)), ok = JSON.stringify(got.map(String)) === JSON.stringify(want.map(String));
    if (!ok) failed++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: ${got.map(x => x ?? 'a dash').join(', ')}; expected ${want.join(', ')}`);
  }
  driver.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.stack); process.exit(1); });
