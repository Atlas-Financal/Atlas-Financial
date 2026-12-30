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

test('Credit: the sum of the rows less what is paid back', () => {
  const at = (paid, total) => head('credit', view(credit({ rowTotals: { paid, total } })));
  assert.deepEqual(at(250, 900), { pair: '$250 / $900', left: '$650 left', name: 'Credit: $250 of $900 paid back. Show what is left' });
  assert.equal(at(105, 25).left, '$0 left', 'more paid back than spent is nothing left');
  assert.equal(at(null, 25).left, '\u2014');
  assert.equal(head('credit', view(credit({}))).left, '\u2014', 'a head without figures');
  const one = head('credit', view(credit({ currentRepaid: figure(80), currentSpent: figure(null, 'unavailable') })));
  assert.equal(one.left, '\u2014', 'one side alone');
});

test('Credit: a subtotal of some cards leaves what is left unknown', () => {
  const lines = [{ id: 'a', label: 'Invented card A', paidBack: figure(30), spent: figure(80), minimum: figure(0), target: figure(80) }];
  const some = { currentRepaid: figure(null, 'unavailable'), currentSpent: figure(null, 'unavailable'), currentSubtotal: { ids: ['a'], repaid: figure(30), spent: figure(80) } };
  assert.deepEqual([head('credit', view(credit(some, lines))).pair, head('credit', view(credit(some, lines))).left], ['$30 / $80 Subtotal', '\u2014']);
});

test('Savings: Forecast\'s own still to fund, else the difference of the two amounts', () => {
  const at = totals => head('savings', view(savings({ goal: 1, fundedGross: 1, ...totals })));
  assert.deepEqual(at({ balance: 500, needed: 2000, stillToFund: 1500 }), { pair: '$500 / $2,000', left: '$1,500 to go', name: 'Savings: $500 of $2,000 saved. Show what is left' });
  assert.equal(at({ balance: 1000, needed: 700, stillToFund: 200 }).left, '$200 to go', 'part of the balance belongs to purchases already made: Forecast\'s figure, never $0');
  assert.equal(at({ balance: 500, needed: 2000, stillToFund: null }).left, '$1,500 to go');
  assert.equal(at({ balance: 900, needed: 700 }).left, '$0 to go');
  assert.equal(at({ balance: null, needed: 700, stillToFund: 200 }).left, '\u2014', 'a dash in the head stays a dash');
});

test('until the first tap the figure\'s own element is what it was', () => {
  assert.ok(draw('cards', view()).includes('<span class="sc-f">$100<i> / $400</i></span>'));
  assert.ok(draw('credit', view(credit({ rowTotals: { paid: 250, total: 900 } }))).includes('data-stack-credit-total><span class="stack-credit-x">$250</span><i> / $900</i></span>'));
});

test('Credit counts this period\'s spending or minimum, never a balance or an earlier debt (owner, Dale, 2026-12-30)', () => {
  const { publishCreditRows } = require('../public/forecast-card-period');
  const card = (id, spent, minimum, paid, more) => ({ id, label: 'Invented ' + id, spent: figure(spent), minimum: figure(minimum), currentPurchaseRepayment: figure(paid), paidBack: figure(paid), ...more });
  const published = publishCreditRows({ totals: {}, lines: [
    card('spends', 300, 25, 100, { balance: figure(5000), target: { ...figure(1200), priorPurchaseRepayment: 900 }, stillToPayBack: figure(1100) }), // 300, not 325 and not 1,200
    card('quiet', 10, 40, 0, { balance: figure(8000), target: figure(40) }), // its minimum is the larger
    { id: 'heloc', label: 'Invented line', minimum: figure(60), paidBack: figure(0), balance: figure(20000), target: figure(60) }, // its minimum alone
  ] });
  const own = head('credit', view({ credit: published }));
  assert.deepEqual([own.pair, own.left], ['$100 / $400', '$300 left']);
});
