'use strict';
// #2560: after a payday, a finished pay period keeps the Surplus it had while it ran, its Budget still set aside, until the bank's list of purchases
// is from after the period's last day, or a close is saved, or the payday transfer has posted. Choice A of the tech lead (#2488, comment 8124784625).
// Real refresh, both savers, the real page scripts; an archive in memory only. Invented household, December 18 to 31, by hand:
//   3,200.00 pay - 364.10 bill - 1,100.00 mortgage - 12.40 card minimum = 1,723.50. Budget 800, 598.45 spent by 10 a.m. on December 31, 60 more at 8 p.m.
//   while it runs 1,723.50 - 800 = 923.50; true close 1,723.50 - 598.45 - 60 = 1,065.05; with the 60 not in the list yet 1,125.05, too high.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '..');
require('../scripts/scoped-card-admission');
const { loadStackPage } = require('./lib/budget-page-harness');
const rule = (eventId, payeePattern, direction) => ({ eventId, payeePattern, atlasAccountId: 'chequing-a', direction });
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [rule('payroll', 'Invented Employer', 'credit'),
  rule('hydro', 'Invented Hydro Co', 'debit'), rule('home', 'Invented Lender', 'debit')] };
const driver = require('./lib/refresh-household/driver')(root, { identity });

const START = '2026-11-06', DEC = { start: '2026-12-18', end: '2026-12-31' }, JAN = '2027-01-01';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { travelvisa: 2001, cashback: 2002 };
const CATEGORIES = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, Mortgage: 511, 'Credit Card Payment': 515 };
const mapped = (ids, collection, atlasRole) => Object.entries(ids).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection, id }, atlasRole }));
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  mappings: [...mapped(CASH, 'cash', 'household-cash'), ...mapped(CARDS, 'debts', 'revolving-credit')] });
const bill = (id, label, amount, day) => ({ id, label, amount, day, payee: label, frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' });
const canonical = () => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0,
    limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: 20000, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 3200, confidence: 'confirmed' }],
    bills: [bill('hydro', 'Invented Hydro Co', 364.10, 21), bill('home', 'Invented Lender', 1100, 22)],
    obligations: [{ id: 'T-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'monthly', day: 28, amount: 12.40,
      confidence: 'confirmed', payingAccount: 'chequing-a' }],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
      opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 800, confidence: 'confirmed', from: ['Groceries'] }] } } });

const row = (acct, date, amount, payee = 'Invented Shop', cat = 'Groceries', more) => ({ acct, date, amount, payee, cat, hour: 6, ...more });
const NOVEMBER = ['2026-11-21', '2026-11-22', '2026-11-28'], DECEMBER = ['2026-12-21', '2026-12-22', '2026-12-28'];
const EVERY = [...['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18'].map(day => row('chequing-a', day, -3200, 'Invented Employer', 'Payroll')),
  ...[JAN, '2027-01-15'].map(day => row('chequing-a', day, -3200, 'Invented Employer', 'Payroll', { hour: 2 })),
  ...[NOVEMBER, DECEMBER].flatMap(([hydro, home, card]) => [row('chequing-a', hydro, 364.10, 'Invented Hydro Co', 'Utilities'),
    row('chequing-a', home, 1100, 'Invented Lender', 'Mortgage'), row('chequing-a', card, 12.40, 'TV124 TFR-TO C/C', 'Transfer', { notes: 'card payment: Travel Visa' }),
    row('travelvisa', card, -12.40, 'PAYMENT - THANK YOU', 'Credit Card Payment')]),
  ...['2026-11-09', '2026-11-23', '2026-12-07'].map(day => row('chequing-b', day, 500)), row('chequing-b', '2026-12-20', 598.45)];
const evening = (amount = 60, acct = 'chequing-b') => row(acct, '2026-12-31', amount, 'Invented Shop', 'Groceries', { hour: 20 });
const at = (day, hour) => Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000;
const LAST_DAY = at('2026-12-31', 10), LAST_NIGHT = at('2026-12-31', 22), AFTER = at(JAN, 3);
// `list`: when the bank last handed over an account's purchases; `balance`: the balance's own time. One time, or one per account.
function snapshot(rows, { list, balance = list }) {
  // An account given as null has no such time at all; its rows are there all the same.
  const none = id => typeof list === 'object' && list[id] === null, of = (time, id) => (typeof time === 'object' ? time[id] ?? time.other : time), iso = time => new Date(time).toISOString(), when = item => at(item.date, item.hour);
  const seen = rows.map((item, i) => ({ ...item, id: 500001 + i })).filter(item => when(item) <= of(list, item.acct));
  const moved = id => rows.filter(item => item.acct === id && when(item) <= of(balance, id)).reduce((sum, item) => sum + item.amount, 0);
  const account = (id, n, more) => ({ id: n, name: 'Invented ' + id, display_name: 'Invented ' + id, currency: 'cad', institution_name: 'Invented Bank',
    balance_last_update: iso(of(balance, id)), ...(none(id) ? {} : { last_fetch: iso(of(list, id)), plaid_last_successful_update: iso(of(list, id)) }), status: 'active', ...more });
  return { tags: [], recurring: [],
    categories: Object.entries(CATEGORIES).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: /Transfer|Payment/.test(name),
      exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, n]) => account(id, n, { type: 'depository', subtype: 'checking', balance: (20000 - moved(id)).toFixed(2), limit: null })),
      ...Object.entries(CARDS).map(([id, n]) => account(id, n, { type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000 }))],
    transactions: seen.map(item => ({ id: item.id, date: item.date, amount: item.amount.toFixed(4), currency: 'cad', payee: item.payee, original_name: item.payee,
      notes: item.notes || null, category_id: CATEGORIES[item.cat], plaid_account_id: CASH[item.acct] || CARDS[item.acct], is_pending: false,
      group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}
const words = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
// The finished period's Surplus, Budget and Surplus again, to the cent, and the running period's button. The page prints whole dollars (owner,
// December 29, 2026), so its button, its Budget line and its Surplus line are held against the same figures, rounded.
const dollars = (value, sign, digits) => (value < 0 ? '\u2212' : sign) + '$' + Math.abs(value).toLocaleString('en-CA', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cents = (value, sign = '') => dollars(value, sign, Number.isInteger(value) ? 0 : 2), whole = (value, sign = '') => dollars(Math.sign(value) * Math.round(Math.abs(value)), sign, 0);
async function shown(data) {
  const page = await loadStackPage({ data: JSON.parse(JSON.stringify(data)) });
  const buttons = Object.fromEntries([...page.blockHtml('timeline').matchAll(/data-stack-period="([\d-]+)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].map(m => [m[1], m[2]]));
  page.selectPeriod(DEC.start);
  const text = words(page.blockHtml('waterfall')), view = page.context().recommendation.payPeriodViews.find(item => item.start === DEC.start);
  const { amount, terms } = view.stackSummary.surplus, budget = terms?.household ?? view.budgetHold;
  const printed = [buttons[DEC.start], text.match(/Budget (\$[\d,.]+)/)?.[1], text.match(/Surplus after deductions (\S+)/)?.[1]];
  if (Number.isFinite(amount)) assert.deepEqual([printed[0], printed[2]], [whole(amount, '+'), whole(amount, '+')], 'the button and the Surplus line');
  if (printed[1]) assert.equal(printed[1], whole(budget), 'the Budget line');
  return { finished: Number.isFinite(amount) ? [cents(amount, '+'), printed[1] && cents(budget), cents(amount, '+')] : printed, running: buttons[JAN], page };
}
const saved = session => session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === DEC.start)
  .map(item => item.publication.closeStackSurplus.amount);
// A session that saw December run: a reading of December 20, and one of 10 a.m. on the last day (923.50).
async function household(rows, ran = '+$923.50') {
  const session = driver.session(), all = [...EVERY, ...rows];
  const open = (day, hour, clock, mode = 'ok') => session.refresh(canonical(), new Date(at(day, hour)).toISOString(), snapshot(all, clock), mode);
  await open('2026-12-20', 12, { list: at('2026-12-20', 10) });
  open.rows = all;
  assert.deepEqual((await shown((await open('2026-12-31', 11, { list: LAST_DAY })).data)).finished[0], ran);
  return { session, open, async see(...reading) { return shown((await open(...reading)).data); } };
}
// Button, Budget line, Surplus line.
const RAN = ['+$923.50', '$800', '+$923.50'], CLOSE = ['+$1,065.05', '$658.45', '+$1,065.05'], NOTHING_MORE = ['+$1,125.05', '$598.45', '+$1,125.05'];

const tests = {};
tests['the issue: the last reading is of 10 a.m. on the last day, 60 is bought that evening'] = async () => {
  const { session, open, see } = await household([evening()]);
  for (const [day, hour] of [[JAN, 5], [JAN, 20], ['2027-01-02', 9], ['2027-01-03', 9]]) {
    const { finished, running } = await see(day, hour, { list: LAST_DAY });
    assert.deepEqual([finished, running], [RAN, '+$2,400'], day + ' ' + hour);
    assert.deepEqual(saved(session), []);
  }
  session.restart();
  assert.deepEqual((await see('2027-01-03', 12, { list: LAST_DAY }, 'late503')).finished, RAN, 'a restart, and the bank does not answer');
  assert.deepEqual((await see('2027-01-04', 11, { list: at('2027-01-04', 9) })).finished, CLOSE);
  assert.deepEqual(saved(session), [1065.05]);
  assert.deepEqual((await shown((await open('2027-01-05', 9, { list: LAST_DAY })).data)).finished, CLOSE, 'a saved close stands, whatever reading comes');
};
tests['what broke the first cut (#2713): the list is from after the last day, the balances are still of it'] = async () => {
  for (const [rows, want] of [[[evening()], CLOSE], [[], NOTHING_MORE]]) {
    const { see } = await household(rows);
    for (const day of [JAN, '2027-01-02', '2027-01-03']) assert.deepEqual((await see(day, 5, { list: AFTER, balance: LAST_DAY })).finished, want, day);
  }
};
tests['the first reading after payday, the everyday account still of the old day'] = async () => {
  const { session, see } = await household([evening()]), lags = { 'chequing-b': LAST_DAY, other: AFTER };
  for (const day of [JAN, '2027-01-02', '2027-01-03']) assert.deepEqual((await see(day, 5, { list: lags })).finished, RAN, day);
  assert.deepEqual(saved(session), []);
  assert.deepEqual((await see('2027-01-04', 11, { list: at('2027-01-04', 9) })).finished, CLOSE);
  assert.deepEqual(saved(session), [1065.05]);
};
// 80 left Bills to a card nobody named: it comes off once more, in full. While it runs 923.50 - 80 = 843.50. A list dated back only in part lost it.
tests['the same, with a card payment that names no card'] = async () => {
  const { see } = await household([evening(), row('chequing-a', '2026-12-23', 80, 'TV125 TFR-TO C/C', 'Transfer')], '+$843.50');
  assert.deepEqual((await see(JAN, 5, { list: { 'chequing-b': LAST_DAY, other: AFTER } })).finished, ['+$843.50', '$800', '+$843.50']);
};
// 30 on the card on December 22 covers its minimum of 12.40: 923.50 + 12.40 = 935.90 while it runs. The 60 is on that card too, unseen.
tests['a card used in the period whose own list is still of the last day'] = async () => {
  const { see } = await household([row('travelvisa', '2026-12-22', 30), evening(60, 'travelvisa')], '+$935.90');
  const lags = { travelvisa: LAST_DAY, other: AFTER };
  assert.deepEqual((await see(JAN, 5, { list: lags, balance: LAST_DAY })).finished, ['+$935.90', '$800', '+$935.90']);
};
// Dot (#2560, comment 8204650384): the card has not reported since December 31, and nothing is saved. A second payday does not end the wait.
//   used in the period, 30 on December 22 and the unseen 60: true 1,723.50 - 598.45 - 30 - 60 = 1,035.05; let go too early 1,095.05
//   used only in the period before, 30 on December 10:       true 1,065.05; let go too early 1,125.05
for (const [when, used, close] of [['in the period', '2026-12-22', ['+$1,035.05', '$688.45', '+$1,035.05']], ['only in the period before', '2026-12-10', CLOSE]])
  tests['a second payday passes while a card used ' + when + ' is silent'] = async () => {
    const { session, open } = await household([row('cashback', used, 30), evening(60, 'cashback')]);
    const see = async (day, hour, clock) => shown((await session.refresh(canonical(), new Date(at(day, hour)).toISOString(), snapshot(open.rows, clock), 'ok', false)).data);
    for (const [day, hour] of [[JAN, 5], ['2027-01-04', 9], ['2027-01-14', 9], ['2027-01-15', 5], ['2027-01-16', 9], ['2027-01-20', 9]]) {
      const now = at(day, hour - 2), { finished } = await see(day, hour, { list: { cashback: LAST_DAY, other: now }, balance: now });
      assert.deepEqual(finished, RAN, day);
    }
    assert.deepEqual((await see('2027-01-21', 9, { list: at('2027-01-21', 7) })).finished, close, 'the card has reported');
    assert.deepEqual(saved(session), []);
  };
tests['a silent card holds it also where no chequing account says when it reported'] = async () => {
  const { session, open } = await household([row('cashback', '2026-12-22', 30), evening(60, 'cashback')]);
  const without = { 'chequing-a': null, 'chequing-b': null, cashback: LAST_DAY, other: AFTER };
  const { data } = await session.refresh(canonical(), new Date(at(JAN, 5)).toISOString(), snapshot(open.rows, { list: without, balance: AFTER }), 'ok', false);
  assert.deepEqual((await shown(data)).finished, RAN);
};
tests['a card nobody used does not hold it'] = async () => {
  const { see } = await household([evening()]);
  assert.deepEqual((await see(JAN, 5, { list: { cashback: at('2026-12-10', 9), other: AFTER }, balance: LAST_DAY })).finished, CLOSE);
};
tests['a list of late on the last day is still of that day'] = async () => { // the 60 is in it; what came after 10 p.m. is not
  const { see } = await household([evening()]);
  assert.deepEqual((await see(JAN, 5, { list: LAST_NIGHT })).finished, RAN);
};
tests['every list from after the last day: worked out at once, and saved'] = async () => {
  const { session, see } = await household([evening()]);
  assert.deepEqual((await see(JAN, 5, { list: AFTER })).finished, CLOSE);
  assert.deepEqual(saved(session), [1065.05]);
};
tests['the timer saves while the page holds the old reading: the close wins'] = async () => {
  const { session, open } = await household([evening()]);
  assert.equal(await session.timed(canonical(), new Date(at('2027-01-04', 0.5)).toISOString(), snapshot([...EVERY, evening()], { list: at('2027-01-04', 0.2) }), DEC), 'appended');
  assert.deepEqual((await shown((await open('2027-01-04', 1, { list: LAST_DAY })).data)).finished, CLOSE);
};
tests['a payday transfer that has posted is final before the reading'] = async () => { // 1,000 moved to Savings on January 1; the everyday account lags
  const { see } = await household([evening(), row('chequing-a', JAN, 1000, 'AB987 TFR-TO 7000001', 'Transfer', { hour: 2 }),
    row('savings', JAN, -1000, 'AB987 TFR-FR 7000002', 'Transfer', { hour: 2 })]);
  const { finished, page } = await see(JAN, 5, { list: { 'chequing-b': LAST_DAY, other: AFTER } });
  assert.equal(page.context().recommendation.payPeriodViews.find(view => view.start === DEC.start).stackSummary.surplus.basis, 'posted-payday-transfer');
  assert.deepEqual([finished[0], finished[2]], ['+$1,000', '+$1,000']);
};
// #2557: the figure of an older reading is not the period's last word. Its tag says so, with the day of that reading; the page prints no note, its lines stay.
tests['a bank reading from before the last day is no final figure, and keeps every line'] = async () => {
  const LINES = /Bills \$1,464 .*Budget \$800 .*Credit \$12 .*Surplus after deductions \+\$924$/;
  for (const read of ['2026-12-30', '2026-12-31']) for (const mode of ['ok', 'late503']) {
    const session = driver.session(), all = [...EVERY, evening()], old = { list: at(read, 10) };
    const look = async (day, hour, clock, how = 'ok') => {
      const { finished, page } = await shown((await session.refresh(canonical(), new Date(at(day, hour)).toISOString(), snapshot(all, clock), how, false)).data);
      const { trust, asOf } = page.context().recommendation.payPeriodViews.find(view => view.start === DEC.start).stackSummary.surplus;
      return { finished, trust, asOf, text: words(page.blockHtml('waterfall')).trim() };
    };
    await look('2026-12-20', 12, { list: at('2026-12-20', 10) });
    assert.equal((await look(read, 11, old)).trust, 'calculated', 'while it runs');
    for (const day of [JAN, '2027-01-02']) {
      const { text, ...rest } = await look(day, 5, old, mode);
      assert.deepEqual(rest, { finished: RAN, trust: 'estimated', asOf: read }, `${read}, opened ${day}, ${mode}`);
      assert.match(text, LINES);
      assert.doesNotMatch(text, /As of/);
    }
    const { finished, trust, asOf } = await look('2027-01-03', 9, { list: at('2027-01-03', 7) });
    assert.deepEqual([finished, trust, asOf], [CLOSE, 'calculated', undefined], 'read after the last day');
  }
};
tests['more bought after the reading than was left in the Budget: the named limit'] = async () => { // 300 of 201.55 left: true 825.05, shown 923.50 as while it ran
  const { see } = await household([evening(300)]);
  assert.deepEqual((await see(JAN, 5, { list: LAST_DAY })).finished, RAN);
};

(async () => {
  await driver.ready;
  const log = console.log, err = console.error; console.log = console.error = () => {};
  let failed = 0;
  for (const [name, test] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await test(); log('ok - ' + name); }
    catch (error) { failed++; log('NOT OK - ' + name + '\n  ' + error.message.split('\n').slice(0, 24).join('\n  ')); }
  }
  console.log = log; console.error = err;
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { process.stderr.write(error.stack + '\n'); process.exit(1); });
