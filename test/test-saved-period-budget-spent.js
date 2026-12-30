'use strict';
// A saved period keeps the Budget spent it closed with (Manual pages 21 and 22,
// amendment 3.1-1). Other spending with no target is stored with no plan, and
// that alone blanked the whole figure. Invented data only (cycle Feb 1-14 2030).
//
//   S1 the saved spent equals what the page showed before the close took over,
//      with no plan figure, and the card prints it
//   S2 a period whose every category has a plan is unchanged
//   S3 the guards that protect spent stay: a row held at another amount, parts
//      that do not add back to the saved total, a withheld row with a plan, and
//      a period with no total each show nothing
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const same = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };

const cards = (() => {
  const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), sandbox);
  const shell = sandbox.window.StackBlocks;
  globalThis.StackBlocks = { register: () => {}, isEstimated: shell.isEstimated, estClass: shell.estClass,
    budgetTrust: shell.budgetTrust, barWidth: shell.barWidth, money: shell.money, pairMoney: shell.pairMoney };
  return require('../public/stack-cards.js');
})();

// The fixture already spends 12.34 on groceries. `extra` adds rows to the ledger.
function close(extra, edit) {
  const raw = input({ day: '2030-02-16', kind: 'closing', periodStart: START, income: true });
  for (const [id, amount, date, text] of extra) raw.payload.transactions.push({ id: 'Invented-' + id,
    account_id: 'Invented-account-0', date, amount, currency: 'cad', category_id: null, payee: text,
    original_name: text.toUpperCase(), is_pending: false, updated_at: '2030-02-16T17:58:00Z',
    balance_last_update: '2030-02-16T17:58:00Z' });
  if (edit) edit(raw);
  delete raw.kind; delete raw.periodStart;
  const time = raw.capturedAt; delete raw.capturedAt;
  const recommend = F.recommend;
  let advice = null;
  F.recommend = (...args) => { advice = recommend(...args); return advice; };
  try {
    const record = Pg.project(History.captureClosing(raw, { now: () => new Date(time) }));
    return { record, before: advice.payPeriodViews.find(row => row.start === START && row.end === END) };
  } finally { F.recommend = recommend; }
}
function replay(record) {
  const raw = input({ day: '2030-02-20', kind: 'first-observed', periodStart: NEXT });
  return F.recommend(raw.data.plan, '2030-02-20', { debts: [], periods: [], periodHistory: [record] })
    .payPeriodViews.find(row => row.start === START && row.end === END);
}
const figures = record => replay(record).stackSummary.closedBudget;
const edited = (record, change) => {
  const copy = JSON.parse(JSON.stringify(record));
  change(copy.content.publication, id => copy.content.publication.householdBudget.find(row => row.id === id));
  return copy;
};
const budgetHead = view => (cards.buildCardsHTML({ data: {}, plan: {}, recommendation: { payPeriodViews: [view] },
  selectedPeriodKey: view.start, Forecast: {} }).split('data-stack-card="budget"')[1] || '').split('</summary>')[0];

// An unlabelled transfer in the bank's own wording has no category: it is Other spending.
const { record, before } = close([['other', '21.00', '2030-02-04', 'AB123 TFR-TO 7000001']]);
const stored = JSON.stringify(record);
const after = replay(record);
const other = record.content.publication.householdBudget.find(row => row.id === 'other-spending');

// S1.
ok(other && other.planned === null && other.trust === 'unavailable' && other.spent === 21 && other.hold === 21,
  'the close saves Other spending with its 21, no plan and an unavailable plan tag');
same(before.budgetProgress.household.actual.amount, 33.34, 'S1 before the close takes over: 12.34 + 21 spent');
same(after.stackSummary.closedBudget, { actual: { amount: 33.34, trust: 'calculated' }, planned: { amount: null, trust: 'unavailable' } },
  'S1 the saved period keeps 33.34 spent and claims no plan');
const head = budgetHead(after);
ok(/\$33(\.34)?</.test(head) && !head.includes(' / $'), 'S1 the card prints the spent figure alone: ' + head);
same(JSON.stringify(record), stored, 'nothing stored changes');

// S2.
same(figures(close([]).record), { actual: { amount: 12.34, trust: 'calculated' }, planned: { amount: 80, trust: 'calculated' } },
  'S2 every category planned: spent and plan as before');

// S3.
const blank = (copy, label) => same(figures(copy), undefined, 'S3 ' + label);
blank(edited(record, (publication, row) => { row('other-spending').hold = 30; publication.budgetHold += 9; }), 'a row held at another amount than it spent');
blank(edited(record, publication => { publication.budgetHold += 1; }), 'parts that do not add back to the saved total');
blank(edited(record, (publication, row) => { row('fuel').trust = 'unavailable'; }), 'a withheld row that has a plan');
blank(edited(record, (publication, row) => { row('other-spending').spent = null; }), 'a row whose spending is unknown');
const noTarget = close([], raw => { delete raw.data.plan.budget.categories.find(item => item.id === 'pets').plannedPayday; }).record;
ok(noTarget.content.publication.budgetHold === null, 'S3 a category with no target leaves the close with no total');
blank(noTarget, 'and there is nothing to check the parts against');

console.log('PASS saved period keeps its Budget spent: ' + checks + ' checks');
