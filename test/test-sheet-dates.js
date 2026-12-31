'use strict';
/* The dates on the mortgage's and the cards' sheets (owner, Dale, December 30, 2026): no pay period above the name; beside a paid
 * mortgage's check the day of the next payment; under a card's name the day its minimum is due. Invented periods, every day by hand.
 *
 * Failure it detects: the pay period coming back, a minimum still open whose day is passed over for a later one, a day from another card,
 * a payment's day standing for the minimum's, a moved day for the scheduled one. */
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), test = require('node:test'), vm = require('node:vm');
const amount = value => ({ amount: value, trust: 'calculated', reasons: [] });
const line = (id, minimum, paid) => ({ id, label: 'Invented ' + id, target: amount(minimum), minimum: amount(minimum), minimumPaid: amount(paid), minimumRemainder: amount(minimum - paid), repaymentProgress: amount(paid), transactions: [] });
const due = (id, date, more = {}) => ({ id, date, kind: 'obligation', planned: 20, stackBillPart: 'cardMinimum', stackBillDebtId: id.replace('-min', ''), ...more });
const saved = (id, date) => ({ id, date, kind: 'obligation', planned: 20 });
const mortgage = (date, paidState) => ({ id: 'home', debtId: 'mortgage', label: 'Mortgage', date, planned: 900, actual: paidState === 'paid' ? 900 : 0, paidState, status: paidState === 'paid' ? 'PAID' : 'still due' });
const period = (start, end, timelineRole, bills, lines) => ({ start, end, role: timelineRole === 'past' ? 'lookback' : timelineRole === 'current' ? 'active' : 'future', timelineRole, bills, householdBudget: [],
  stackSummary: { credit: { lines, totals: {} }, bills: {} } });
const LINES = [line('blue', 20, 5), line('green', 40, 40), line('red', 0, 0), line('grey', 30, 0), line('gold', 25, 0)];
const PERIODS = [period('2031-02-15', '2031-02-28', 'past', [saved('blue-min', '2031-02-20')], LINES),
  period('2031-03-01', '2031-03-14', 'current', [due('blue-min', '2031-03-05'), due('green-min', '2031-03-12'),
    { id: 'grey-min', date: '2031-03-07', planned: 30, stackBillPart: 'other' }, due('grey-min', '2031-03-09', { scheduledDate: '2031-03-08' }), mortgage('2031-03-01', 'paid')], LINES),
  period('2031-03-15', '2031-03-28', 'next', [due('green-min', '2031-04-02'), mortgage('2031-03-15', 'planned')], LINES),
  period('2031-03-29', '2031-04-11', 'future', [due('blue-min', '2031-04-05'), due('red-min', '2031-04-07'), due('gold-min', '2031-04-09'), mortgage('2031-03-29', 'planned')], LINES)];
const PLAN = { obligations: [['blue-min', 'blue'], ['green-min', 'green'], ['red-min', 'red'], ['grey-min', 'grey'], ['gold-min', 'gold']].map(([id, debtId]) => ({ id, debtId })) };
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
function sheet(start, key) {
  const page = { console, URLSearchParams, Intl, Map, Set, WeakMap, Number, String, Object, Array, JSON, Math, Date, document: undefined };
  page.window = page; vm.createContext(page);
  for (const file of ['stack-shell.js', 'stack-credit.js', 'stack-sheet.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8'), page, { filename: file });
  return page.StackSheet.html({ data: { debts: [], plan: PLAN, meta: { asOf: '2031-03-10' } }, plan: PLAN, selectedPeriodKey: start, recommendation: { payPeriodViews: PERIODS,
    billHistory: { home: [{ date: '2031-03-01', amount: 900, amountBasis: 'posted-actual', trust: 'calculated', paidState: 'paid', paidConfirmed: true }] } }, Forecast: {} }, key);
}
const NOW = '2031-03-01';

test('a card: its kind, its name and the day of its minimum, no pay period', () => {
  assert.match(text(sheet(NOW, 'card:blue')), /^Credit Invented blue Minimum due Mar 5 /, 'five of twenty paid: still this one, although its day has passed');
  assert.match(text(sheet(NOW, 'card:green')), /^Credit Invented green Minimum due Apr 2 /, 'paid in full: the next one');
  assert.match(text(sheet(NOW, 'card:red')), /^Credit Invented red Minimum due Apr 7 /, 'none in this period: the next one');
  for (const id of ['blue', 'green', 'red']) assert.doesNotMatch(text(sheet(NOW, 'card:' + id)), /Mar 1 \u2013 14/);
});

test('only the minimum itself names the day', () => {
  assert.match(text(sheet(NOW, 'card:grey')), /^Credit Invented grey Minimum due Mar 8 /, 'not the payment of March 7, not the moved day March 9');
  assert.doesNotMatch(text(sheet(NOW, 'card:gold')), /Minimum due/, 'open, and no day of its own: never the day of a later one');
});

test('a finished period names its own day, and nothing where it had none', () => {
  assert.match(text(sheet('2031-02-15', 'card:blue')), /^Credit Invented blue Minimum due Feb 20 /);
  assert.doesNotMatch(text(sheet('2031-02-15', 'card:green')), /Minimum due/);
});

test('the mortgage: its name alone, and beside the check the next payment', () => {
  const now = text(sheet(NOW, 'mortgage:home@2031-03-01'));
  assert.match(now, /^Mortgage \$900 \u2713 Next payment Mar 15/, now);
  assert.doesNotMatch(now, /Mar 1 \u2013 14/);
  assert.doesNotMatch(text(sheet('2031-03-15', 'mortgage:home@2031-03-15')), /Next payment/, 'one that is still to come shows its own day');
});
