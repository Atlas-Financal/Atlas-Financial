'use strict';
/* What a tap on the amounts in a card's head shows (owner, Dale, 2026-12-30): each card and each state, drawn by the real
 * shell, cards and Credit blocks from invented publications. The tap itself, the page around it and the keyboard are proved in
 * a browser (test/browser-stack-amounts-left.js). Every expected amount below is written by hand.
 *
 * Failure it detects: a wrong or invented "left", a figure where the head has a dash, Forecast's own figure passed over.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const START = '2031-03-01';
// The page's own scripts in a page of their own, with a pile small enough to draw a block and press a button in.
function load() {
  const page = { console, URLSearchParams, Intl, Map, Set, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    document: undefined };
  page.window = page;
  vm.createContext(page);
  const blocks = {};
  for (const file of ['stack-shell.js', 'stack-cards.js', 'stack-credit.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8'), page, { filename: file });
    if (file !== 'stack-shell.js') continue;
    const register = page.StackBlocks.register;
    page.StackBlocks.register = (name, draw) => { blocks[name] = draw; register(name, draw); };
  }
  return { B: page.StackBlocks, blocks };
}
const figure = (amount, trust = 'calculated') => ({ amount, trust, reasons: [] });
const view = (summary = {}, more = {}) => ({ start: START, end: '2031-03-14', role: 'active', timelineRole: 'current', bills: [], householdBudget: [], ...more,
  stackSummary: { bills: { paid: 100, other: 400, trust: 'calculated', paidTrust: 'calculated' }, ...summary } });
function draw(block, row) {
  const { blocks } = load(), el = { innerHTML: '', addEventListener() {}, querySelector: () => null };
  blocks[block](el, { data: { debts: [], meta: { asOf: '2031-03-10' } }, plan: {}, selectedPeriodKey: START, recommendation: { payPeriodViews: [row] }, Forecast: {} });
  return el.innerHTML;
}
const text = html => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
// One head: what it prints, and what its button says and would show. The other face comes from the same call the block made.
function head(card, row) {
  const { B, blocks } = load(), calls = [], real = B.headAmounts;
  B.headAmounts = (...args) => { calls.push(args); return real(...args); };
  const el = { innerHTML: '', addEventListener() {}, querySelector: () => null };
  blocks[card === 'credit' ? 'credit' : 'cards'](el, { data: { debts: [], meta: { asOf: '2031-03-10' } }, plan: {}, selectedPeriodKey: START,
    recommendation: { payPeriodViews: [row] }, Forecast: {} });
  const call = calls.find(args => args[0] === card);
  const own = card === 'credit' ? el.innerHTML : el.innerHTML.split(`data-stack-card="${card}"`)[1].split('</summary>')[0];
  const button = /<button type="button" class="stack-turn" data-stack-turn="([^"]+)" aria-label="([^"]+)"><\/button>/.exec(own);
  if (!call) return { button: !!button };
  assert.equal(button[1], card);
  const left = B.leftOf(call[2]);
  return { pair: text(/class="(?:sc-f|stack-credit-figure)[^>]*>([\s\S]*?)<button/.exec(own)[1]), name: button[2],
    left: call[2].partial || !left ? '\u2014' : B.pairMoney(left.amount, 0) + ' ' + left.word };
}
const budget = (spent, planned, more = {}) => ({ budgetProgress: { household: { actual: figure(spent), planned: figure(planned) } }, ...more });
const savings = totals => ({ savings: { items: [{ id: 'trip', label: 'Invented trip', saved: 1, needed: 2, trust: 'calculated' }], totals: { trust: 'calculated', ...totals } } });
const credit = (totals, lines = []) => ({ credit: { lines, totals } });

test('Bills: the total less what is paid', () => {
  const bills = (paid, other) => head('bills', view({ bills: { paid, other, trust: 'calculated', paidTrust: 'calculated' } }));
  assert.deepEqual(bills(100, 400), { pair: '$100 / $400', left: '$300 left', name: 'Bills: $100 of $400 paid. Show what is left' });
  assert.equal(bills(400, 400).left, '$0 left');
  assert.equal(bills(100.4, 400.6).left, '$300 left', 'from the unrounded amounts (300.20), not from $100 and $401');
  assert.equal(bills(41.7, 42).left, '$0.30 left', 'a rest under half a dollar never reads $0');
  assert.deepEqual(bills(null, 400), { pair: '\u2014 / $400', left: '\u2014', name: 'Bills: not available of $400 paid. Show what is left' });
  assert.equal(bills(null, null).left, '\u2014');
});

test('Bills of a saved close: its own paid and total', () => {
  const closed = view({ bills: { atClose: { paid: 150, total: 200, trust: 'calculated', listed: [] } } }, { role: 'lookback', timelineRole: 'past', capturedClose: { closingState: 'complete-at-capture' } });
  assert.equal(head('bills', closed).left, '$50 left');
});

test('Budget: left, over, and with the unsorted debits the head counts', () => {
  const at = (spent, planned, summary) => head('budget', view(summary, budget(spent, planned)));
  assert.deepEqual(at(250, 1000), { pair: '$250 / $1,000', left: '$750 left', name: 'Budget: $250 of $1,000 spent. Show what is left' });
  assert.equal(at(1200, 1000).left, '$200 over');
  assert.equal(at(1000, 1000).left, '$0 left');
  assert.equal(at(1000.3, 1000).left, '$0.30 over');
  assert.deepEqual([at(250, 1000, { budgetUnsorted: figure(50) }).pair, at(250, 1000, { budgetUnsorted: figure(50) }).left], ['$300 / $1,000', '$700 left']);
  assert.equal(at(null, 1000).left, '\u2014');
});

test('Budget: a subtotal of what is known leaves what is left unknown', () => {
  const row = view({}, { budgetProgress: { household: { actual: { ...figure(null, 'unavailable'), subtotal: figure(60, 'estimated') }, planned: figure(500) } } });
  assert.deepEqual([head('budget', row).pair, head('budget', row).left], ['$60 / $500', '\u2014']);
});

test('one amount alone has nothing to switch to', () => {
  assert.deepEqual(head('budget', view({}, budget(78, null, { role: 'lookback', timelineRole: 'past' }))), { button: false });
  assert.deepEqual(head('savings', view(savings({ balance: 50, balanceHeadTrust: 'calculated' }))), { button: false });
});

test('Credit: the page prints Forecast\'s one figure, whatever its two amounts are', () => {
  const at = (paid, total, rowsLeft) => head('credit', view(credit({ rowTotals: { paid, total }, ...(rowsLeft === undefined ? {} : { rowsLeft }) })));
  assert.deepEqual(at(250, 900, 650), { pair: '$250 / $900', left: '$650 left', name: 'Credit: $250 of $900 paid back. Show what is left' });
  assert.equal(at(600, 385, 385).left, '$385 left', 'not the difference of the two amounts');
  assert.equal(at(400, 400, 0).left, '$0 left');
  assert.equal(at(250, 900, null).left, '\u2014', 'withheld by Forecast');
  assert.equal(at(250, 900).left, '\u2014', 'not published: never a difference of the page\'s own');
  assert.equal(head('credit', view(credit({}))).left, '\u2014', 'a head without figures');
  assert.equal(head('credit', view(credit({ currentRepaid: figure(80), currentSpent: figure(100) }))).left, '\u2014', 'a head that is not the sum of its rows');
});

test('Credit: a subtotal of some cards leaves what is left unknown', () => {
  const lines = [{ id: 'a', label: 'Invented card A', paidBack: figure(30), spent: figure(80), minimum: figure(0), target: figure(80) }];
  const some = { currentRepaid: figure(null, 'unavailable'), currentSpent: figure(null, 'unavailable'), currentSubtotal: { ids: ['a'], repaid: figure(30), spent: figure(80) } };
  assert.deepEqual([head('credit', view(credit(some, lines))).pair, head('credit', view(credit(some, lines))).left], ['$30 / $80 Subtotal', '\u2014']);
});

test('Savings: Forecast\'s own still to fund, and a dash where it has none', () => {
  const at = totals => head('savings', view(savings({ goal: 1, fundedGross: 1, ...totals })));
  assert.deepEqual(at({ balance: 500, needed: 2000, stillToFund: 1500 }), { pair: '$500 / $2,000', left: '$1,500 to go', name: 'Savings: $500 of $2,000 saved. Show what is left' });
  assert.equal(at({ balance: 1000, needed: 700, stillToFund: 200 }).left, '$200 to go', 'part of the balance belongs to purchases already made: Forecast\'s figure, never $0');
  assert.equal(at({ balance: 900, needed: 700, stillToFund: 0 }).left, '$0 to go');
  assert.equal(at({ balance: 2440, needed: 1300, stillToFund: null }).left, '\u2014', 'one goal is not funded: never "$0 to go"');
  assert.equal(at({ balance: 500, needed: 2000 }).left, '\u2014', 'never the difference of the two amounts');
  assert.equal(at({ balance: null, needed: 700, stillToFund: 200 }).left, '\u2014', 'a dash in the head stays a dash');
});

test('until the first tap the figure\'s own element is what it was', () => {
  assert.ok(draw('cards', view()).includes('<span class="sc-f">$100<i> / $400</i></span>'));
  assert.ok(draw('credit', view(credit({ rowTotals: { paid: 250, total: 900 } }))).includes('data-stack-credit-total><span class="stack-credit-x">$250</span><i> / $900</i></span>'));
});

// Forecast's own figure, on the rows it publishes. Every "left" is written by hand: what each card still asks for, never below zero, added up.
const Period = require('../public/forecast-card-period');
const NONE_DUE = { amount: null, trust: 'unavailable', reasons: ['no-minimum-due-in-period'] };
const unknown = (...reasons) => ({ amount: null, trust: 'unavailable', reasons });
const NOT_PAID = unknown('paid-unavailable', 'repayment-zero-unproved', 'no-confirmed-paying-side-payments', 'card-payment-destination-unconfirmed');
const card = (id, paid, spent, more) => ({ id, label: 'Invented ' + id, spent: figure(spent), minimum: NONE_DUE, currentPurchaseRepayment: figure(paid), paidBack: figure(paid), ...more });
const loc = (paid, minimum) => ({ id: 'heloc', label: 'Invented line', spent: unknown('not-a-spend-card'), minimum: minimum === null ? NONE_DUE : figure(minimum), paidBack: figure(paid) });
const publish = (lines, unnamedCents) => Period.publishCreditRows({ totals: {}, lines }, unnamedCents);
const PAIRS = [
  ['one card above its share, two unpaid', [card('a', 0, 271), card('b', 0, 114.2), card('c', 600, 0)], '$600 / $385', 385.2, '$385 left'],
  ['two cards, one overpaid', [card('a', 500, 300), card('b', 0, 200)], '$500 / $500', 200, '$200 left'],
  ['two cards, none overpaid', [card('a', 100, 300), card('b', 0, 200)], '$100 / $500', 400, '$400 left'],
  ['three cards, one with a minimum only', [card('a', 1200, 300), card('b', 0, 0, { minimum: figure(50) }), card('c', 0, 400)], '$1,200 / $750', 450, '$450 left'],
  ['a card without a feed, its minimum not paid', [card('a', 500, 300), { ...card('b', 0, 0), noFeed: true, spent: unknown('account-transaction-evidence-unavailable'),
    minimum: figure(50), currentPurchaseRepayment: unknown('current-purchase-allocation-unavailable'), paidBack: NOT_PAID }], '$500 / $350', 50, '$50 left'],
  ['the line of credit paid extra', [loc(1000, 50), card('a', 0, 600)], '$1,000 / $650', 600, '$600 left'],
  ['the line of credit\'s minimum not paid', [loc(0, 50), card('a', 500, 300)], '$500 / $350', 50, '$50 left'],
  ['pending purchases count', [card('a', 500, 300), card('b', 0, 260, { spent: { ...figure(260, 'estimated'), reasons: ['includes-pending'] } })], '$500 / $560', 260, '$260 left'],
  ['everything paid', [card('a', 300, 300), loc(50, 50)], '$350 / $350', 0, '$0 left'],
  ['spending and minimum: the larger, never a balance or an earlier debt (owner, Dale, 2026-12-30)', [
    card('spends', 100, 300, { minimum: figure(25), balance: figure(5000), target: { ...figure(1200), priorPurchaseRepayment: 900 }, stillToPayBack: figure(1100) }),
    card('quiet', 0, 10, { minimum: figure(40), balance: figure(8000) }), { ...loc(0, 60), balance: figure(20000) }], '$100 / $400', 300, '$300 left'],
  ['an upcoming period: nothing is spent yet', [card('a', 0, 0, { spent: unknown('future-not-observed'), minimum: figure(80), currentPurchaseRepayment: unknown('current-purchase-allocation-unavailable'),
    paidBack: { ...figure(0), reasons: ['paid-unavailable-counted-as-zero', 'future-not-observed'] } })], '$0 / $80', 80, '$80 left'],
];
for (const [name, lines, pair, left, says] of PAIRS) test('Credit, card by card: ' + name, () => {
  const published = publish(lines), own = head('credit', view({ credit: published }));
  assert.deepEqual([published.totals.rowsLeft, own.pair, own.left], [left, pair, says]);
});

test('Credit: a payment with no card named is on no row and lowers nothing', () => {
  const published = publish([card('a', 0, 300)], 30000), own = head('credit', view({ credit: published }));
  assert.deepEqual([own.pair, own.left], ['$300 / $300', '$300 left']);
});

test('Credit: what a row prints counts, whatever is not known about the card', () => {
  const NO_READING = unknown('account-transaction-evidence-unavailable'), UNREAD = unknown('paid-unavailable', 'paying-account-not-observed');
  for (const [name, line, left] of [
    ['kept by hand, without a feed: $0 / $0', card('a', 0, 0, { noFeed: true, spent: NO_READING, currentPurchaseRepayment: UNREAD, paidBack: UNREAD }), 0],
    ['spending not read: its minimum', card('a', 0, 0, { spent: NO_READING, minimum: figure(35), currentPurchaseRepayment: UNREAD, paidBack: UNREAD }), 35],
    ['payments not read: $0 / $20', card('a', 0, 20, { currentPurchaseRepayment: UNREAD, paidBack: UNREAD }), 20],
    ['held, its spending known: $100 / $300', card('a', 100, 300, { cardActivityHold: true }), 200],
  ]) assert.equal(publish([line, card('b', 0, 100)]).totals.rowsLeft, 100 + left, name);
});

test('Credit: a row that prints a dash, or no row at all, leaves what is left unknown', () => {
  const row = (paid, total) => ({ id: 'x', label: 'Invented x', creditRow: { paid, total, held: false, exact: false } });
  assert.deepEqual([[row(0, 50), row(null, 20)], [row(0, 50), row(10, null)], [row(0, 50), { id: 'y' }], []].map(lines => Period.creditRowsLeft(lines)), [null, null, null, null]);
  assert.equal(Period.creditRowsLeft([row(0, 50), row(30, 20)]), 50, 'control');
});

test('Credit: the reviewer\'s page, from the real Forecast: two cards unpaid, one without a feed paid $600', () => {
  const Forecast = require('../public/forecast'), data = structuredClone(require('./fixtures/figures-inputs/stack-card-summary.json').data);
  const answer = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data, { periods: null, settlementEvidence: null }));
  const now = answer.payPeriodViews.find(row => row.role === 'active').stackSummary.credit;
  assert.deepEqual([now.totals.rowTotals, now.totals.rowsLeft], [{ paid: 0, total: 385.2 }, 385.2], 'the fixture as it is: 271 and 114.20');
  const manual = now.lines.find(line => line.noFeed), paid = figure(600);
  const again = publish(now.lines.map(line => (line === manual ? { ...line, creditDisplay: { paid: 'postedPaymentSent', spent: 'spent' }, postedPaymentSent: paid, paidBack: paid } : line)));
  const own = head('credit', view({ credit: again }));
  assert.deepEqual([own.pair, own.left], ['$600 / $385', '$385 left']);
});

// The rows of the Budget card (owner, Dale, 2026-12-30: "when i tap on these budget amounts i want to see X over or Xleft").
const cat = (id, spent, planned, more = {}) => ({ id, label: 'Invented ' + id, spent, planned, trust: 'calculated', plannedTrust: 'calculated', ...more });
function rows(budgetRows, more = {}) {
  const { B, blocks } = load(), calls = [], real = B.headAmounts;
  B.headAmounts = (...args) => { calls.push(args); return real(...args); };
  const el = { innerHTML: '', addEventListener() {}, querySelector: () => null };
  const v = view({}, { ...budget(1448, 1455), householdBudget: budgetRows, ...more });
  blocks.cards(el, { data: { debts: [], meta: { asOf: '2031-03-10' } }, plan: {}, selectedPeriodKey: START, recommendation: { payPeriodViews: [v] }, Forecast: {} });
  return budgetRows.map(({ id, label }) => {
    const html = el.innerHTML.split('data-stack-sheet="budget:' + id + '"')[1].split('</li>')[0], call = calls.find(args => args[0] === 'budget:' + id);
    const name = /data-stack-turn="budget:[^"]+" aria-label="([^"]+)"/.exec(html)?.[1] ?? null;
    if (!call) return { shown: text(html.split('class="sc-a"')[1].replace(/^>/, '')), left: null, name };
    const left = B.leftOf(call[2]);
    assert.ok(name.startsWith(label + ':'), 'the button says which row');
    return { shown: text(/class="sc-a">([\s\S]*?)<button/.exec(html)[1]), left: B.pairMoney(left.amount, 0) + ' ' + left.word, name };
  });
}

test('a Budget row: what is left of its budget, or what is over it', () => {
  const [over, under, even, untouched] = rows([cat('groceries', 1408, 900), cat('fuel', 240, 555), cat('fun', 60, 60), cat('pets', 0, 75)]);
  assert.deepEqual([over.shown, over.left], ['$1,408 / $900', '$508 over']);
  assert.deepEqual([under.shown, under.left], ['$240 / $555', '$315 left']);
  assert.deepEqual([even.left, untouched.left], ['$0 left', '$75 left']);
  assert.equal(under.name, 'Invented fuel: $240 of $555 spent. Show what is left');
});

test('a Budget row without a budget, or without a known amount, has no such button', () => {
  const [noPlan, noAmount] = rows([cat('extra', 40, null), cat('held', null, 100, { withheldReason: 'card-purchase-coverage' })]);
  assert.deepEqual([noPlan.left, noPlan.name], [null, null]);
  assert.deepEqual([noAmount.left, noAmount.name], [null, null]);
});

test('a refund that is larger than what was spent leaves more than the budget', () => {
  assert.equal(rows([cat('clothes', -20, 100)])[0].left, '$120 left');
});
