'use strict';
/* #2624, #2687: a shop's return posted after the pay period of its purchase. That period took the purchase off and keeps its record. The return's own
 * date decides: it raises the Surplus of the period it arrives in, once, whether or not the ledger grouped it with its purchase.
 * Through the real refresh path: the running page, the finished page, the save by the timer and the save by a refresh, and the next period.
 * Invented household, by hand. Pay 1,000 each period, planned 260 (groceries 200, restaurants 60), groceries 200 bought from Weekly.
 *   Dec 4 to 17, 100 of restaurants on card C: 1,000 - 200 - 100 = 700 saved.
 *   Dec 18 to 31, those 100 back: runs at 1,000 - 260 = 740, finished 1,000 - (200 - 100) = 900. Without the return 800.
 * Its purchase is found by the shop: the return carries the same payee and bank text, on the same account and in the same category, and fits one of its
 * purchases (or the ledger grouped the two). A cashback, a reward, a statement credit or another shop's credit brings nothing back.
 * The card: a payment sent before the return repaid the older purchase and takes nothing off. After it nothing is owed for it, so it comes off (3.11).
 * `node test/test-return-after-its-period.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' }] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const START = '2026-11-06', BEFORE = { start: '2026-12-04', end: '2026-12-17' }, PERIOD = { start: '2026-12-18', end: '2026-12-31' }, NEXT = '2027-01-01', BILLS = 'chequing-a', WEEKLY = 'chequing-b', SAVINGS = 'savings';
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
const row = (acct, date, amount, payee, cat, more) => ({ acct, date: date.length === 2 ? '2026-12-' + date : date, amount, payee, cat, ...more });
const groceries = (acct, date, amount, more) => row(acct, date, amount, 'Invented Grocer', 'Groceries', more);
const restaurant = (acct, date, amount, more) => row(acct, date, amount, 'Invented Diner', 'Restaurants', more);
const NOTE = { triangle: 'card payment: Triangle Mastercard', tdcc: 'card payment: TD Personal Credit Card', cashback: 'card payment: TD Cash Back Visa' };
const sent = (from, amount, date = '28', card = 'tdcc') => [row(from, date, amount, 'TV123 TFR-TO C/C', 'Transfer', { notes: NOTE[card] }), row(card, date, -amount, 'PAYMENT - THANK YOU', 'Transfer')];
const PAYS = ['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15'].map(date => ({ acct: BILLS, date, amount: -1000, payee: 'Invented Employer', cat: 'Payroll' }));
const FOOD = ['2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21', '2027-01-04'].map(date => ({ acct: WEEKLY, date, amount: 200, payee: 'Invented Grocer', cat: 'Groceries' }));
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
function snapshot(rows, day, hour) {
  // `from` and `until`: the days the bank shows the row, where that is not from its own date on. `group`: rows the household grouped in the ledger.
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => (r.from || r.date) <= day && !(r.until && day >= r.until));
  const moved = id => seen.filter(r => r.acct === id && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  const entry = r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.bank || r.payee, notes: r.notes || null, category_id: CATS[r.cat],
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
const closes = (s, period) => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === period.start).map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
const surplus = (data, start = PERIOD.start) => driver.advise(data).payPeriodViews.find(v => v.start === start)?.stackSummary?.surplus?.amount ?? null;
async function play(rows, { minimums = [], restart = false } = {}) {
  const all = [...PAYS, ...FOOD, ...rows], step = (day, hour) => [household(minimums), at(day, hour).toISOString(), snapshot(all, day, hour)];
  const [timed, pressed] = [driver.session(), driver.session()];
  for (const s of [timed, pressed]) await s.refresh(...step('2026-12-17', 12), 'ok', false);
  await timed.timed(...step('2026-12-18', 0), BEFORE); await pressed.refresh(...step('2026-12-18', 1));
  const running = [];
  for (const s of [timed, pressed]) running.push(surplus((await s.refresh(...step('2026-12-31', 12), 'ok', false)).data));
  if (restart) for (const s of [timed, pressed]) s.restart();
  await timed.timed(...step('2027-01-01', 0), PERIOD);
  const page = surplus((await pressed.refresh(...step('2027-01-01', 1))).data), last = (await pressed.refresh(...step('2027-01-14', 12))).data;
  const one = list => list.every(figure => figure === list[0]) ? list[0] : list;
  return { before: one([...closes(timed, BEFORE), ...closes(pressed, BEFORE)]), running: one(running),
    finished: one([page, ...closes(timed, PERIOD), ...closes(pressed, PERIOD), surplus(last)]), next: surplus(last, NEXT) };
}
// By hand: what Dec 4 to 17 holds, Dec 18 to 31 running and finished, January running (1,000 - 260 unless a case says otherwise).
const hand = async (rows, [before, running, finished, next = 740], options) => assert.deepEqual(await play(rows, options), { before, running, finished, next });
const bought = (amount = 100, date = '10', more) => restaurant('tdcc', date, amount, more), back = (amount = 100, date = '22', more) => restaurant('tdcc', date, -amount, more);
// The return as the shop sends it, and the same one grouped with its purchase in the ledger.
const both = async (rows, figures, options) => { await hand([bought(), back(), ...rows], figures, options); await hand([bought(100, '10', { group: true }), back(100, '22', { group: true }), ...rows], figures, options); };

const tests = {
  async 'the return raises the period it arrives in, once; the period before and the next stay'() { await both([], [700, 740, 900]); },
  async 'part of it, two equal ones, and one from Weekly'() {
    await hand([bought(), back(40)], [700, 740, 840]);
    await hand([bought(50), bought(50), back(50), back(50)], [700, 740, 900]);
    await hand([restaurant(WEEKLY, '10', 100), restaurant(WEEKLY, '22', -100)], [700, 740, 900]);
  },
  async 'spending over the plan: the return lowers the one pot while the period runs too'() {
    // 200 more groceries: 400 - 100 = 300 spent, 700 running and finished.
    await both([groceries(WEEKLY, '23', 200)], [700, 700, 700]);
  },
  async 'a new purchase on another card comes off once (#2687)'() {
    // 28.35 fits the plan: 740 running, 1,000 - 200 - 28.35 + 48 = 819.65. 300 does not: 200 + 300 - 100 = 400, 600.
    const small = [restaurant('mbna', '23', 28.35)];
    await hand([bought(48), back(48), ...small], [752, 740, 819.65]);
    await hand([bought(48, '10', { group: true }), back(48, '22', { group: true }), ...small], [752, 740, 819.65]);
    await hand([groceries('tdcc', '10', 48), groceries('tdcc', '22', -48), groceries('mbna', '23', 28.35)], [752, 740, 819.65]);
    await both([restaurant('mbna', '23', 300)], [700, 600, 600]);
  },
  async 'new purchases on the same card, paid or not'() {
    // 150 of groceries on C: 200 + 150 - 100 = 250 spent, 750. The older purchase was paid in its own period.
    const now = [...sent(BILLS, 100, '15'), groceries('tdcc', '21', 150)];
    await both(now, [700, 740, 750]);
    await both([...now, ...sent(BILLS, 150)], [700, 740, 750]);
  },
  async 'the card paid before the return, and after it'() {
    await both(sent(BILLS, 100, '20'), [700, 740, 900]);
    // Nothing was owed for it any more: 100 more has left Bills.
    await both(sent(BILLS, 100, '28'), [700, 640, 800]);
    await both(sent(BILLS, 100, '2027-01-08'), [700, 740, 900, 640]);
  },
  async 'two returns of one purchase: never more than was bought'() {
    // 60 and then 60 of 100: the second fits no longer. All of it back in its own period: nothing left for a second one.
    await hand([bought(), back(60), back(60, '2027-01-06')], [700, 740, 860]);
    await hand([bought(), back(100, '15'), back()], [800, 740, 800]);
  },
  async 'posted on the last day, on payday, and a server that starts again'() {
    await hand([bought(), back(100, '31')], [700, 740, 900]);
    await hand([bought(), back(100, '2027-01-01')], [700, 740, 800]);
    await hand([bought(), back()], [700, 740, 900], { restart: true });
  },
  async 'two shops in one category: the return belongs to its own shop'() {
    const bistro = { payee: 'Invented Bistro' };
    await hand([bought(), bought(100, '11', bistro), back(100, '22', bistro)], [600, 740, 900]);
    await hand([bought(40), bought(100, '11'), back()], [660, 740, 900]);
    // 150 bought at the other shop now, on the same card and paid: 200 + 150 - 100 = 250 spent, 750.
    await hand([bought(), ...sent(BILLS, 100, '15'), bought(150, '21', bistro), back(), ...sent(BILLS, 150)], [700, 740, 750]);
    // The shop's own points paid 20 of it: money back from the shop, so the household paid 80: 1,000 - 200 + 20.
    await hand([bought(), back(20)], [700, 740, 820]);
  },
  async 'control: a purchase already refunded, to whatever account or category, does not come back again'() {
    // 1,000 - 200 - 100 + 100 = 800 for the period of both; the later credit finds nothing left.
    await hand([bought(), restaurant(WEEKLY, '14', -100), back()], [800, 740, 800]);
    await hand([bought(), restaurant(WEEKLY, '14', -100), back()], [800, 740, 800], { restart: true });
    await hand([bought(), groceries('tdcc', '14', -100, { payee: 'Invented Diner' }), back()], [800, 740, 800]);
    // Refunded to Weekly this period, where 100 of restaurants from another card takes it off, and once more to the card: once. 300 - 100 = 200.
    const other = restaurant('mbna', '19', 100, { payee: 'Invented Bistro' });
    await hand([bought(), other, restaurant(WEEKLY, '21', -100), back()], [700, 740, 800]);
    // The same shop credits the card twice beside another shop's purchase: once as well.
    await hand([bought(), other, back(100, '21'), back()], [700, 740, 800]);
  },
  // From here on right before the cure as well, and it has to stay so.
  async 'control: three ordinary periods, with and without the purchase'() {
    await hand([], [800, 740, 800]);
    await hand([bought()], [700, 740, 800]);
    await hand([bought(), ...sent(BILLS, 100, '20')], [700, 740, 800]);
  },
  async 'control: its purchase cannot be found, so nothing comes back'() {
    await hand([back()], [800, 740, 800]);
    await hand([bought(60), back(100)], [740, 740, 800]);
    await hand([bought(), restaurant('mbna', '22', -100)], [700, 740, 800]);
  },
  async 'control: a cashback or a statement credit in the category of an older purchase is no return'() {
    const credit = (amount, date = '22', category = 'Restaurants', payee = 'CASH BACK') => row('tdcc', date, -amount, payee, category);
    await hand([bought(), credit(20)], [700, 740, 800]);
    await hand([bought(), credit(25, '22', 'Restaurants', 'STATEMENT CREDIT')], [700, 740, 800]);
    await hand([bought(), credit(20, '31')], [700, 740, 800]);
    await hand([bought(), credit(20), credit(20, '26')], [700, 740, 800]);
    await hand([bought(), credit(150)], [700, 740, 800]);
    await hand([credit(20)], [800, 740, 800]);
    // On the day of the purchase it lowers that period's own spending: 1,000 - 200 - 80 = 720.
    await hand([bought(), credit(20, '10')], [720, 740, 800]);
    // Filed under groceries, which this period did buy, it lowers those: 820, as before this change. By hand it is no return: 800.
    await hand([bought(), credit(20, '22', 'Groceries')], [700, 740, 820]);
  },
  async 'control: a statement credit that carries the shop\'s name is no return'() {
    await hand([bought(), back(100, '22', { bank: 'STATEMENT CREDIT' })], [700, 740, 800]);
    await hand([bought(), back(100, '22', { payee: 'STATEMENT CREDIT INVENTED DINER' })], [700, 740, 800]);
  },
  async 'control: another shop, or a marketplace with another name each time'() {
    await hand([bought(), back(100, '22', { payee: 'Invented Pub' })], [700, 740, 800]);
    await hand([bought(60), bought(100, '11', { payee: 'Invented Bistro' }), back()], [640, 740, 800]);
    const names = [{ payee: 'INVMKT CA*1A2B' }, { payee: 'INVMKT REFUND 9Z' }];
    await hand([bought(100, '10', names[0]), back(100, '22', names[1])], [700, 740, 800]);
    // Payee and bank text have to agree. A payment service has one payee for many shops, a bank one general text.
    const service = bank => ({ payee: 'INVENTED PAY', bank: 'INVENTED PAY *' + bank }), text = { bank: 'POINT OF SALE 12' };
    await hand([bought(100, '10', service('DINER')), back(100, '22', service('BISTRO'))], [700, 740, 800]);
    await hand([bought(100, '10', service('DINER')), bought(100, '11', service('BISTRO')), back(100, '22', service('DINER'))], [600, 740, 900]);
    await hand([bought(100, '10', text), back(100, '22', { ...text, payee: 'Invented Pub' })], [700, 740, 800]);
    // Grouped in the ledger it comes back, whatever the names.
    await hand([bought(100, '10', { ...names[0], group: true }), back(100, '22', { ...names[1], group: true })], [700, 740, 900]);
    // #2687 without the shop's name stays on the low side, as before: 740 - 28.35.
    await hand([bought(48), back(48, '22', { payee: 'Invented Pub' }), restaurant('mbna', '23', 28.35)], [752, 711.65, 800]);
  },
  async 'control: a repayment of the card filed under restaurants is no return'() {
    await hand([bought(), row(BILLS, '20', 100, 'TV123 TFR-TO C/C', 'Transfer', { notes: NOTE.tdcc }), row('tdcc', '20', -100, 'PAYMENT - THANK YOU', 'Restaurants')], [700, 740, 800]);
  },
  async 'control: a return inside its own period, alone and beside a new purchase'() {
    await hand([bought(100, '19'), back()], [800, 740, 800]);
    // 100 - 100 + 30 = 30 on the line: 770.
    await hand([bought(100, '19'), back(), bought(30, '23')], [800, 740, 770]);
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
