'use strict';
// #2737: a card payment that shows on the card later than three days after it left Bills, over a weekend or a bank holiday, is still one
// payment: the card's minimum comes off once. Real refresh, both savers (after a refresh, and timed), an archive in memory only.
// Dot's household: pay 1,000 a period, 150 of groceries from the everyday account, 100 bought on the card on December 15 (in the period before,
// saved at 750), a minimum of 40 due December 30. Period December 18 to 31. By hand 1,000 - 150 = 850: the 100 Bills sends in December repays
// what the period before took off, and covers the minimum.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '..');
require('../scripts/scoped-card-admission');
const rule = (eventId, payeePattern, atlasAccountId, direction) => ({ eventId, payeePattern, atlasAccountId, direction });
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [rule('payroll', 'Invented Employer', 'chequing-a', 'credit'),
  rule('second-pay', 'Invented Workshop', 'chequing-a', 'credit'), rule('stream', 'Invented Streaming', 'travelvisa', 'debit')] };
const driver = require('./lib/refresh-household/driver')(root, { identity });

const START = '2026-11-06', DEC = { start: '2026-12-18', end: '2026-12-31' };
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { travelvisa: 2001, cashback: 2002 };
const NOTES = { travelvisa: 'card payment: Travel Visa', cashback: 'card payment: TD Cash Back Visa' };
const CATEGORIES = { Groceries: 501, Payroll: 507, Transfer: 508, Subscriptions: 510, 'Credit Card Payment': 515 };
const mapped = (ids, collection, atlasRole) => Object.entries(ids).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection, id }, atlasRole }));
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  mappings: [...mapped(CASH, 'cash', 'household-cash'), ...mapped(CARDS, 'debts', 'revolving-credit')] });
const PAYDAYS = ['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01'];
const income = (id, amount) => ({ id, label: 'Invented ' + id, frequency: 'biweekly', anchor: START, amount, confidence: 'confirmed' });
const DOT = { pay: 1000, budget: 100, spent: 150 }, DUET = { pay: 2104.37, second: 703.47, budget: 670, spent: 0 };
const canonical = home => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0,
    limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: 5000, evidenceDate: START, confidence: 'confirmed' })) },
    income: [income('payroll', home.pay), ...(home.second ? [income('second-pay', home.second)] : [])],
    bills: home.bill ? [{ id: 'stream', label: 'Invented Streaming', amount: home.bill, day: 19, payee: 'Invented Streaming', frequency: 'monthly', confidence: 'confirmed',
      payingAccount: 'travelvisa' }] : [],
    obligations: [{ id: 'T-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'monthly', day: 30, amount: 40, confidence: 'confirmed',
      payingAccount: 'chequing-a' }],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
      opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: home.budget, confidence: 'confirmed', from: ['Groceries'] }] } } });

const row = (acct, date, amount, payee = 'Invented Shop', cat = 'Groceries', more) => ({ acct, date, amount, payee, cat, ...more });
const buy = (amount, date, card = 'travelvisa') => row(card, date, amount);
// Out of the account on `out`, on the card on `on` (null: not shown yet). `note: null`: nothing names the card.
const pay = (amount, out, on, { card = 'travelvisa', note = NOTES[card], acct = 'chequing-a' } = {}) => [
  row(acct, out, amount, 'TV124 TFR-TO C/C', 'Transfer', { notes: note }),
  ...(on ? [row(card, on, -amount, 'PAYMENT - THANK YOU', 'Credit Card Payment')] : [])];
const every = home => [...PAYDAYS.flatMap(day => [row('chequing-a', day, -home.pay, 'Invented Employer', 'Payroll'),
  ...(home.second ? [row('chequing-a', day, -home.second, 'Invented Workshop', 'Payroll')] : [])]),
  ...(home.spent ? ['2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21'].map(day => row('chequing-b', day, home.spent, 'Invented Grocer')) : []),
  ...(home.bill ? ['2026-11-19', '2026-12-19'].map(day => row('travelvisa', day, home.bill, 'Invented Streaming', 'Subscriptions')) : []),
  ...pay(40, '2026-11-27', '2026-11-27'), buy(100, '2026-12-15')];
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
function snapshot(rows, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((item, i) => ({ ...item, id: 500001 + i })).filter(item => item.date <= day);
  const moved = id => seen.filter(item => item.acct === id).reduce((sum, item) => sum + item.amount, 0);
  const account = (id, n, more) => ({ id: n, name: 'Invented ' + id, display_name: 'Invented ' + id, currency: 'cad', institution_name: 'Invented Bank',
    balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active', ...more });
  return { tags: [], recurring: [],
    categories: Object.entries(CATEGORIES).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: /Transfer|Payment/.test(name),
      exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, n]) => account(id, n, { type: 'depository', subtype: 'checking', balance: (5000 - moved(id)).toFixed(2), limit: null })),
      ...Object.entries(CARDS).map(([id, n]) => account(id, n, { type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000 }))],
    transactions: seen.map(item => ({ id: item.id, date: item.date, amount: item.amount.toFixed(4), currency: 'cad', payee: item.payee, original_name: item.payee,
      notes: item.notes || null, category_id: CATEGORIES[item.cat], plaid_account_id: CASH[item.acct] || CARDS[item.acct], is_pending: false,
      group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}
// The page on December 31, the finished page, and what each saver stored on January 1.
async function play(rows, home = DOT) {
  const all = [...every(home), ...rows], step = (day, hour) => [canonical(home), at(day, hour).toISOString(), snapshot(all, day, hour)];
  const timer = driver.session(), refresh = driver.session();
  const read = data => driver.advise(data).payPeriodViews.find(view => view.start === DEC.start)?.stackSummary?.surplus?.amount ?? null;
  const saved = session => session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === DEC.start)
    .map(item => (item.closingState === 'provisional' ? 'provisional' : item.publication.closeStackSurplus?.amount ?? null)).join() || 'not saved';
  let running;
  for (const session of [timer, refresh]) for (const day of ['2026-12-05', '2026-12-17', '2026-12-24', '2026-12-31'])
    running = read((await session.refresh(...step(day, 12), 'ok', false)).data);
  await timer.timed(...step('2027-01-01', 0), DEC);
  refresh.restart();
  const { data } = await refresh.refresh(...step('2027-01-01', 12));
  return { running, finished: read(data), timer: saved(timer), refresh: saved(refresh) };
}
const all = amount => ({ running: amount, finished: amount, timer: String(amount), refresh: String(amount) });
const same = async (rows, amount, home) => assert.deepEqual(await play(rows, home), all(amount));

const tests = {};
for (const [out, on, days] of [['2026-12-22', '2026-12-24', 'two days'], ['2026-12-18', '2026-12-22', 'over a weekend'], ['2026-12-24', '2026-12-29', 'over Christmas'],
  ['2026-12-22', '2026-12-29', 'three bank days, seven in all']])
  tests[`Dot: sent ${out}, on the card ${on} (${days}): 850`] = () => same(pay(100, out, on), 850);
// By hand: 2,104.37 + 703.47 = 2,807.84; while it runs the Budget of 670 is held.
for (const [out, on] of [['2026-12-21', '2026-12-24'], ['2026-12-18', '2026-12-22'], ['2026-12-24', '2026-12-29']])
  tests[`Duet: sent ${out}, on the card ${on}: 2,137.84 on the last day, 2,807.84 after it`] = async () =>
    assert.deepEqual(await play(pay(100, out, on), DUET), { ...all(2807.84), running: 2137.84 });
tests['15 bought as well: 850 - 15'] = () => same([...pay(100, '2026-12-24', '2026-12-29'), buy(15, '2026-12-20')], 835);
tests['60 bought as well, more than the minimum: 850 - 60, as before'] = () => same([...pay(100, '2026-12-24', '2026-12-29'), buy(60, '2026-12-20')], 790);
// 2,807.84 - 60 - 11.99 = 2,735.85; while it runs the 60 is inside the Budget: 2,807.84 - 670 - 11.99 = 2,125.85.
tests['Duet: 60 bought and a bill of 11.99 on the same card: 2,735.85, the bill once'] = async () =>
  assert.deepEqual(await play([...pay(100, '2026-12-22', '2026-12-29'), buy(60, '2026-12-20')], { ...DUET, bill: 11.99 }), { ...all(2735.85), running: 2125.85 });
// Nothing names the card, so the one receipt does (OD-044): an estimate, which pays no minimum. Before, all 100 came off beside it and nothing was saved.
tests['a payment without a note is known by its one receipt, as within three days: 850 - 40'] = async () => {
  await same(pay(100, '2026-12-22', '2026-12-24', { note: null }), 810);
  await same(pay(100, '2026-12-24', '2026-12-29', { note: null }), 810);
};
tests['two cards, one equal payment each, both named: neither is taken for the other'] = () => // the 100 on the second card came off the period before
  same([buy(100, '2026-12-14', 'cashback'), ...pay(100, '2026-12-24', '2026-12-29'), ...pay(100, '2026-12-24', '2026-12-29', { card: 'cashback' })], 850);
tests['an equal payment without a note beside it stays its own: 850 - 100'] = () =>
  same([...pay(100, '2026-12-22', '2026-12-29'), ...pay(100, '2026-12-24', null, { note: null })], 750);
// Not clear, or too late: the figure stays as it was, too low and never too high.
const unclear = { running: 610, finished: 610, timer: 'not saved', refresh: 'not saved' };
tests['two equal payments without a note and a receipt on each of two cards: nothing is guessed'] = async () =>
  assert.deepEqual(await play([...pay(100, '2026-12-24', '2026-12-29', { note: null }), ...pay(100, '2026-12-24', '2026-12-29', { note: null, card: 'cashback' })]), unclear);
tests['a payment from another account may own the receipt: nothing is guessed'] = async () =>
  assert.deepEqual(await play([...pay(100, '2026-12-24', null, { note: null }), ...pay(100, '2026-12-28', '2026-12-29', { note: null, acct: 'chequing-b' })]), unclear);
tests['two equal payments to one card whose receipts could change places: as before'] = () =>
  same([buy(100, '2026-12-14'), ...pay(100, '2026-12-24', '2026-12-29'), ...pay(100, '2026-12-24', '2026-12-29')], 810);
tests['four bank days, or eight days in all, is too late'] = async () => {
  await same(pay(100, '2026-12-18', '2026-12-24'), 810);
  await same(pay(100, '2026-12-21', '2026-12-29'), 810);
};

(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, test] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await test(); console.log('ok - ' + name); }
    catch (error) { failed++; console.error('NOT OK - ' + name + '\n  ' + error.message.split('\n').slice(0, 30).join('\n  ')); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error.stack); process.exit(1); });
