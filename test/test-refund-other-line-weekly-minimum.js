'use strict';
/* #2519: bought on a card, returned under another Budget line, and the card's minimum paid from the everyday (Weekly) account. The Budget takes the
 * return off once, so what is left of the purchases is less than they were: the minimum beyond it comes off Surplus (Amendment 3.8, one card, one hold).
 * It was given back in full, and the finished Surplus was shown and saved up to one minimum too high.
 * Through the real refresh path: the finished page, the save by the timer and the save by a refresh.
 * Invented household, by hand. Dec 18 to 31: pay 1,000, groceries 200, restaurants 130 on another card = 670. Card C has a minimum of 42 due Dec 30.
 *   150 of groceries on C, 42 sent: the 42 is inside the 150: 670 - 150 = 520.
 *   120 of it back: 30 stay on C, the larger is 42: 670 - 42 = 628, whatever line the 120 is filed under and whoever paid.
 * `node test/test-refund-other-line-weekly-minimum.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' }] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const START = '2026-11-06', PERIOD = { start: '2026-12-18', end: '2026-12-31' }, BILLS = 'chequing-a', WEEKLY = 'chequing-b', SAVINGS = 'savings';
const CASH = { [BILLS]: 1001, [WEEKLY]: 1002, [SAVINGS]: 1003 }, CARDS = { cashback: 2002, tdcc: 2003, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Restaurants: 502, Payroll: 507, Transfer: 508, Fees: 509 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' }))] });
const OPEN = { [BILLS]: 5000, [WEEKLY]: 3000, [SAVINGS]: 3000 };
const category = (id, label, plannedPayday) => ({ id, label, class: 'essential', plannedPayday, confidence: 'confirmed', from: [label] });
const household = minimums => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay: 8, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: OPEN[id], evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }], bills: [],
    obligations: minimums.map(([debtId, day, amount]) => ({ id: debtId + '-min', label: 'Invented ' + debtId, debtId, effect: 'payment', frequency: 'monthly', day, amount,
      confidence: 'confirmed', payingAccount: BILLS })),
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['triangle'], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: BILLS, purchases: [] } },
    budget: { categories: [category('groceries', 'Groceries', 200), category('restaurants', 'Restaurants', 60)] } } });
const row = (acct, date, amount, payee, cat, more) => ({ acct, date: '2026-12-' + date, amount, payee, cat, ...more });
const groceries = (acct, date, amount, more) => row(acct, date, amount, 'Invented Grocer', 'Groceries', more);
const restaurant = (acct, date, amount, more) => row(acct, date, amount, 'Invented Diner', 'Restaurants', more);
const NOTE = { tdcc: 'card payment: TD Personal Credit Card', cashback: 'card payment: TD Cash Back Visa' };
const sent = (from, amount, date = '28', card = 'tdcc') => [row(from, date, amount, 'TV123 TFR-TO C/C', 'Transfer', { notes: NOTE[card] }), row(card, date, -amount, 'PAYMENT - THANK YOU', 'Transfer')];
const interest = amount => row('tdcc', '26', amount, 'INTEREST CHARGES', 'Fees');
const PAYS = ['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01'].map(date => ({ acct: BILLS, date, amount: -1000, payee: 'Invented Employer', cat: 'Payroll' }));
const FOOD = ['2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21'].map(date => ({ acct: WEEKLY, date, amount: 200, payee: 'Invented Grocer', cat: 'Groceries' }));
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
function snapshot(rows, day, hour) {
  // `from` and `until`: the days the bank shows the row, where that is not from its own date on. `group`: rows the household grouped in the ledger.
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => (r.from || r.date) <= day && !(r.until && day >= r.until));
  const moved = id => seen.filter(r => r.acct === id && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  const entry = r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
    plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: r.pending === true, group_parent_id: r.group ? 700001 : null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null });
  const grouped = seen.filter(r => r.group).map(entry);
  const parent = grouped.length > 1 ? [{ ...grouped[0], id: 700001, date: grouped.at(-1).date, amount: grouped.reduce((sum, r) => sum + Number(r.amount), 0).toFixed(4), payee: 'Invented group',
    original_name: 'Invented group', plaid_account_id: null, manual_account_id: null, is_group_parent: true, group_parent_id: null,
    children: grouped.map(r => ({ id: r.id, plaid_account_id: r.plaid_account_id, manual_account_id: null, group_parent_id: 700001 })) }] : [];
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: name === 'Transfer',
    exclude_from_budget: false, archived: false, is_group: false })),
  accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (OPEN[id] - moved(id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: [...seen.map(entry), ...parent] };
}
const closes = s => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === PERIOD.start).map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
const surplus = data => driver.advise(data).payPeriodViews.find(v => v.start === PERIOD.start)?.stackSummary?.surplus?.amount ?? null;
async function play(rows, { minimums = [['tdcc', 30, 42]], restart = false } = {}) {
  const all = [...PAYS, ...FOOD, ...rows], step = (day, hour) => [household(minimums), at(day, hour).toISOString(), snapshot(all, day, hour)];
  const [timed, pressed] = [driver.session(), driver.session()];
  for (const s of [timed, pressed]) await s.refresh(...step('2026-12-31', 12), 'ok', false);
  if (restart) for (const s of [timed, pressed]) s.restart();
  await timed.timed(...step('2027-01-01', 0), PERIOD);
  const page = surplus((await pressed.refresh(...step('2027-01-01', 1))).data);
  const later = surplus((await pressed.refresh(...step('2027-01-05', 12))).data); // saved by then, and read back in the next period
  return { page, timer: closes(timed), refresh: closes(pressed), later };
}
const finished = async (rows, hand, options) => assert.deepEqual(await play(rows, options), { page: hand, timer: [hand], refresh: [hand], later: hand });
const M = restaurant('mbna', '20', 130), B = groceries('tdcc', '19', 150), back = (amount = 120, date = '27', more) => restaurant('tdcc', date, -amount, more);

const tests = {
  async 'the minimum from Weekly, the return under another line'() { await finished([M, B, back(), ...sent(WEEKLY, 42)], 628); },
  async 'the return the other way round: bought as restaurants, returned as groceries'() {
    await finished([M, restaurant('tdcc', '19', 150), groceries('tdcc', '27', -120), ...sent(WEEKLY, 42)], 628);
  },
  async 'more than the minimum from Weekly, and part from Weekly and part from Bills'() {
    // The 42 due Nov 30 was never paid and rolled on (OD-055, #2719): of the 150 it takes its 42 as well, 670 - 42 - 42 = 586.
    await finished([M, B, back(), ...sent(WEEKLY, 150)], 586);
    await finished([M, B, back(), ...sent(WEEKLY, 20, '23'), ...sent(BILLS, 22)], 628);
  },
  async 'equal rows: two purchases, two returns'() {
    await finished([M, groceries('tdcc', '19', 75), groceries('tdcc', '19', 75), back(60), back(60), ...sent(WEEKLY, 42)], 628);
  },
  async 'all of it back: the whole minimum comes off'() {
    // 150 more in restaurants so the line holds the whole return: 670 - 150 - 42 = 478.
    await finished([M, restaurant('mbna', '22', 150), B, back(150), ...sent(WEEKLY, 42)], 478);
    await finished([M, restaurant('mbna', '22', 150), B, back(150), ...sent(WEEKLY, 20, '23'), ...sent(BILLS, 22)], 478);
  },
  async 'interest on the card beside it'() {
    // 30 + 5 is below the minimum: 628. 30 + 20 is above: 670 - 50 = 620.
    await finished([M, B, back(), interest(5), ...sent(WEEKLY, 42)], 628);
    await finished([M, B, back(), interest(20), ...sent(WEEKLY, 42)], 620);
  },
  async 'pending first, posted on the last day; and a server that starts again before the period ends'() {
    await finished([M, B, back(120, '30', { pending: true, until: '2026-12-31' }), back(120, '30', { from: '2026-12-31' }), ...sent(WEEKLY, 42)], 628);
    await finished([M, B, back(), ...sent(WEEKLY, 42)], 628, { restart: true });
  },
  async 'a second card keeps its own sum'() {
    // 80 on card K cover its 25: 628 - 80 = 548.
    await finished([M, B, back(), groceries('cashback', '19', 80), ...sent(WEEKLY, 25, '28', 'cashback'), ...sent(WEEKLY, 42)], 548, { minimums: [['tdcc', 30, 42], ['cashback', 29, 25]] });
  },
  async 'a purchase of the period before, too small to hold the minimum'() {
    // It came off its own period. 5 of it still open: 30 + 5 hold 35 of the 42: 640 - 7 = 633.
    await finished([groceries('tdcc', '10', 5), M, B, back(), ...sent(WEEKLY, 42)], 633);
  },
  // From here on right before the cure as well, and it has to stay so.
  async 'control: no return, or one on the first day of the next period'() {
    await finished([M, B, ...sent(WEEKLY, 42)], 520);
    await finished([M, B, { ...back(), date: '2027-01-01' }, ...sent(WEEKLY, 42)], 520);
  },
  async 'control: enough stays on the card for its minimum'() {
    // 50 stay: 670 - 50 = 620. Exactly 42 stay: 628.
    await finished([M, B, back(100), ...sent(WEEKLY, 42)], 620);
    await finished([M, B, back(108), ...sent(WEEKLY, 42)], 628);
  },
  async 'control: the return finds nothing, or less, on its line, so the Budget keeps the purchase'() {
    // Nothing bought in restaurants: 800 - 150 = 650. 60 bought and 60 taken off: 740 - 90 = 650.
    await finished([B, back(), ...sent(WEEKLY, 42)], 650);
    await finished([restaurant('mbna', '20', 60), B, back(), ...sent(WEEKLY, 42)], 650);
  },
  async 'control: a return on another card leaves this one alone'() { await finished([M, B, restaurant('mbna', '27', -30), ...sent(WEEKLY, 42)], 550); },
  async 'control: a return the ledger grouped with a purchase of the period before repays that one, not these'() {
    // The 120 of Dec 10 came off the period before. 670 - 150 + 120 = 640, and the 42 is inside the 150, whoever sent it.
    const old = [restaurant('tdcc', '10', 120, { group: true }), M, B, back(120, '27', { group: true })];
    await finished([...old, ...sent(WEEKLY, 42)], 640);
    await finished([...old, ...sent(BILLS, 42)], 640);
  },
  async 'control: the minimum repays a purchase of the period before that is still open'() {
    // 100 of Dec 10 came off its own period and is still on the card: the 42 repays that, nothing more comes off. 670 - 30 = 640.
    await finished([groceries('tdcc', '10', 100), M, B, back(), ...sent(WEEKLY, 42)], 640);
    await finished([groceries('tdcc', '10', 100), M, B, back(), ...sent(BILLS, 42)], 640);
  },
  async 'control: Bills repaid a purchase of the period before, and met the minimum with it'() {
    // 100 of Dec 10 came off its own period. The 100 from Bills repays it and meets the 42 (#2525): only the 30 come off, 670 - 30 = 640.
    // What Weekly sends after that is no minimum any more, and Weekly's own extra takes nothing off: 640 still. It was 628 before #2525,
    // when the minimum came off beside the older purchase. The same household that bought 30 and returned nothing reads the same.
    const older = [groceries('tdcc', '10', 100), ...sent(BILLS, 100, '19'), M], bought = groceries('tdcc', '19', 30);
    await finished([...older, B, back()], 640);
    await finished([...older, B, back(), ...sent(WEEKLY, 42)], 640);
    await finished([...older, bought, ...sent(WEEKLY, 42)], 640);
    // 42 more from Bills is Bills' own money: 142 sent for 100 + 30, 12 beyond: 628.
    await finished([...older, B, back(), ...sent(BILLS, 42)], 628);
  },
  async 'control: a pending purchase that posts is counted for the card too'() {
    // 150 - 120 + 40 = 70 on the card: 670 - 70 = 600.
    await finished([M, B, groceries('tdcc', '30', 40, { pending: true, until: '2026-12-31' }), groceries('tdcc', '31', 40), back(), ...sent(WEEKLY, 42)], 600);
  },
  async 'control: the minimum from Bills or from Savings'() {
    await finished([M, B, back(), ...sent(BILLS, 42)], 628);
    // Savings pays the 42: only the 30 come off, 640.
    await finished([M, B, back(), ...sent(SAVINGS, 42)], 640);
  },
};
(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, run] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await run(); process.stdout.write('ok - ' + name + '\n'); }
    catch (error) { failed++; process.stdout.write('NOT OK - ' + name + '\n  ' + String(error.message).split('\n').slice(0, 24).join('\n  ') + '\n'); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
