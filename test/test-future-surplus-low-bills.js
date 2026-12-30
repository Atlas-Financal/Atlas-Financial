'use strict';
// #2743: Bills holds less than the open card purchases, and one payment on a card names no source. Every later pay period lost its Surplus and
// its Credit, though neither reads a balance. Real refresh and the real page scripts; an archive in memory only.
// Invented: pay 1,000 a period, Budget 100, a card minimum of 40 due on the 30th. The running period is October 9 to 22, with groceries of 150
// from the everyday account and 300 on the card, 50 of unknown source received by the card. By hand:
//   running 1,000 - 150 - 300 = 550. October 23 to November 5: 1,000 - 100 = 900: the minimum of 40 repays part of the 300 that came off in October
//   (test/lib/cards-one-rule/RULE.md, 6), and payday shows the same 900. The period after it, with no minimum: 900 as well.
// The yardstick for every other household: the same rows with plenty of money in Bills, where the figures were always shown.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '..');
require('../scripts/scoped-card-admission');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [],
  rules: [{ eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' }] };
const driver = require('./lib/refresh-household/driver')(root, { identity });

const START = '2026-09-11', PLENTY = 5000, SHORT = -2900; // Bills on September 11; two or three pays later 60 is left of the lower one
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { travelvisa: 2001, cashback: 2002 };
const CATEGORIES = { Groceries: 501, Payroll: 507, Transfer: 508, Unsorted: 530, 'Credit Card Payment': 515 };
const mapped = (ids, collection, atlasRole) => Object.entries(ids).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection, id }, atlasRole }));
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  mappings: [...mapped(CASH, 'cash', 'household-cash'), ...mapped(CARDS, 'debts', 'revolving-credit')] });
const minimum = (debtId, amount, day = 30) => ({ id: debtId + '-min', label: 'Invented minimum', debtId, effect: 'payment', frequency: 'monthly', day, amount,
  confidence: 'confirmed', payingAccount: 'chequing-a' });
const opening = (id, bills) => (id === 'chequing-a' ? bills : 5000);
const canonical = (bills, home) => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0,
    limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 70, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: opening(id, bills), evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }],
    bills: home.rent ? [{ id: 'rent', label: 'Invented rent', amount: home.rent, day: 2, payee: 'Invented Landlord', frequency: 'monthly', confidence: 'confirmed',
      payingAccount: 'chequing-a' }] : [],
    obligations: [minimum('travelvisa', 40), ...(home.payDown ? [minimum('cashback', 30)] : [])], commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: home.payDown ? ['cashback'] : [],
      opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 100, confidence: 'confirmed', from: ['Groceries'] }] } } });

const row = (acct, date, amount, payee = 'Invented Shop', cat = 'Groceries', more) => ({ acct, date, amount, payee, cat, ...more });
const received = (amount, date, card = 'travelvisa') => row(card, date, -amount, 'PAYMENT - THANK YOU', 'Credit Card Payment');
const sent = (amount, date, notes) => row('chequing-a', date, amount, 'TV124 TFR-TO C/C', 'Transfer', { notes });
const TRAVEL = 'card payment: Travel Visa', CASHBACK = 'card payment: TD Cash Back Visa';
const EVERY = [...['2026-09-11', '2026-09-25', '2026-10-09', '2026-10-23'].map(day => row('chequing-a', day, -1000, 'Invented Employer', 'Payroll')),
  ...['2026-09-14', '2026-09-28', '2026-10-12'].map(day => row('chequing-b', day, 150)), sent(40, '2026-09-30', TRAVEL), received(40, '2026-09-30'),
  row('travelvisa', '2026-10-13', 300)];
const UNKNOWN = received(50, '2026-10-14');
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 7) * 3600000);
function snapshot(rows, day, bills) {
  const when = new Date(at(day, 12) - 600000).toISOString(), seen = rows.map((item, i) => ({ ...item, id: 500001 + i })).filter(item => item.date <= day);
  const moved = id => seen.filter(item => item.acct === id && !item.pending).reduce((sum, item) => sum + item.amount, 0);
  const account = (id, n, more) => ({ id: n, name: 'Invented ' + id, display_name: 'Invented ' + id, currency: 'cad', institution_name: 'Invented Bank',
    balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active', ...more });
  return { tags: [], recurring: [],
    categories: Object.entries(CATEGORIES).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: /Transfer|Payment/.test(name),
      exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, n]) => account(id, n, { type: 'depository', subtype: 'checking', balance: (opening(id, bills) - moved(id)).toFixed(2), limit: null })),
      ...Object.entries(CARDS).map(([id, n]) => account(id, n, { type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000 }))],
    transactions: seen.map(item => ({ id: item.id, date: item.date, amount: item.amount.toFixed(4), currency: 'cad', payee: item.payee, original_name: item.payee,
      notes: item.notes || null, category_id: CATEGORIES[item.cat], plaid_account_id: CASH[item.acct] || CARDS[item.acct], is_pending: item.pending === true,
      group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}
async function read(rows, bills, home = {}, days = ['2026-10-15']) {
  const session = driver.session(), all = [...EVERY, ...rows], out = [];
  for (const day of ['2026-10-10', ...days]) {
    const { data } = await session.refresh(canonical(bills, home), at(day, 12).toISOString(), snapshot(all, day, bills), 'ok', false);
    const advice = driver.advise(data), of = role => advice.payPeriodViews.filter(view => view.role === role);
    if (day !== '2026-10-10') out.push({ data, codes: (advice.cardPurchaseCoverage.issues || []).map(issue => issue.code), running: of('active')[0].stackSummary.surplus.amount,
      later: of('future').map(({ start, stackSummary: { surplus, credit } }) => ({ start, amount: surplus.amount, trust: surplus.trust, terms: surplus.terms,
        credit: credit.totals.deduction.amount })), cash: [advice.paydayAllocation?.movable ?? null, ...of('future').map(view => view.balanceAfterDeductions)] });
  }
  return out;
}
const amounts = reading => reading.later.map(period => period.amount);
const HOLD = ['coverage-bills-backing-unconfirmed'], BY_HAND = [900, 900, 900, 900, 900], NOTHING_BOUGHT = [860, 900, 860, 900, 860]; // before the 300 stood on the card its minimums came off whole

const tests = {};
tests['every later period shows its own income less its own deductions'] = async () => {
  const [short] = await read([UNKNOWN], SHORT);
  assert.deepEqual([short.codes, short.running, amounts(short)], [HOLD, 550, BY_HAND]);
  assert.ok(short.later.every(period => period.trust === 'estimated'), 'never stronger than an estimate');
  assert.ok(short.cash.every(amount => amount === null), 'what may be moved and every cash figure stay withheld');
};
tests['on the page: Surplus is a figure and the two Credit headings agree'] = async () => {
  const [{ data }] = await read([UNKNOWN], SHORT), page = await loadStackPage({ data: JSON.parse(JSON.stringify(data)), periods: { monthly: [] } });
  for (const [start, credit, asked, surplus] of [['2026-10-23', 0, 40, 900], ['2026-11-06', 0, 0, 900]]) {
    page.selectPeriod(start);
    const text = block => stripMarkup(page.blockHtml(block)).replace(/\s+/g, ' ');
    assert.match(text('waterfall'), new RegExp('− Credit \\$' + credit + ' .*Surplus after deductions \\+\\$' + surplus));
    assert.match(text('credit'), new RegExp('\\$0 / \\$' + asked + ' Invented travelvisa'));
  }
};
tests['the figure does not jump: before the doubt, during it, the day Bills is filled up, and on payday'] = async () => {
  const filled = [row('savings', '2026-10-19', 2500, 'AB987 TFR-TO 7000001', 'Transfer'), row('chequing-a', '2026-10-19', -2500, 'AB987 TFR-FR 7000003', 'Transfer')];
  for (const rows of [[UNKNOWN], [UNKNOWN, ...filled]]) {
    const days = await read(rows, SHORT, {}, ['2026-10-12', '2026-10-15', '2026-10-20', '2026-10-23']);
    assert.deepEqual(days.slice(0, 3).map(amounts), [NOTHING_BOUGHT, BY_HAND, BY_HAND]);
    assert.deepEqual([days[3].running, amounts(days[3])], [900, BY_HAND.slice(1)]);
  }
};
const households = {
  'a card that is only paid down, its minimum of 30 due as well: 870': [[UNKNOWN], { payDown: true }, 870],
  'that card received the unknown payment': [[received(50, '2026-10-14', 'cashback')], { payDown: true }, 870],
  'that card was paid 90 this period': [[UNKNOWN, sent(90, '2026-10-12', CASHBACK), received(90, '2026-10-12', 'cashback')], { payDown: true }, 870],
  'a purchase still pending on the card': [[UNKNOWN, row('travelvisa', '2026-10-14', 70, 'Invented Shop', 'Groceries', { pending: true })], {}, 900],
  'a purchase still pending on the other card': [[UNKNOWN, row('cashback', '2026-10-14', 70, 'Invented Shop', 'Groceries', { pending: true })], {}, 900],
  'rent of 400 on the 2nd: 500': [[UNKNOWN], { rent: 400 }, 500],
  'an older purchase never paid back': [[UNKNOWN, row('travelvisa', '2026-09-30', 80)], {}, 900],
  'a payment from Bills that names no card': [[UNKNOWN, sent(75, '2026-10-14')], {}, 900],
  'money back for a purchase': [[UNKNOWN, row('travelvisa', '2026-10-14', -40)], {}, 900],
  'a payment the card returned': [[UNKNOWN, sent(100, '2026-10-10', TRAVEL), received(100, '2026-10-10'),
    row('travelvisa', '2026-10-14', 100, 'PAYMENT REVERSED', 'Credit Card Payment')], {}, 900] };
for (const [name, [rows, home, next]] of Object.entries(households)) tests['as with plenty of money in Bills: ' + name] = async () => {
  const [[short], [plenty]] = [await read(rows, SHORT, home), await read(rows, PLENTY, home)];
  assert.deepEqual([short.codes, plenty.codes], [HOLD, []]);
  assert.equal(short.later[0].amount, next);
  assert.deepEqual([short.running, short.later], [plenty.running, plenty.later]);
};
tests['a doubt about a card itself still withholds the later periods'] = async () => {
  const credit = row('travelvisa', '2026-10-14', -20, 'Invented credit', 'Unsorted', { pending: true });
  const [short] = await read([UNKNOWN, credit], SHORT);
  assert.ok(short.codes.some(code => !HOLD.includes(code)), short.codes.join());
  assert.ok(short.later.every(period => period.amount === null && period.terms === null), 'no amount and no deduction lines');
};

(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, test] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await test(); console.log('ok - ' + name); }
    catch (error) { failed++; console.error('NOT OK - ' + name + '\n  ' + error.message.split('\n').slice(0, 24).join('\n  ')); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error.stack); process.exit(1); });
