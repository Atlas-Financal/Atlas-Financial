'use strict';
// Invented household: 2000 income, 400 groceries, one 80 bill.
// A proved bill debit is counted once: 2000 - 400 - 80 = 1520.
// An unlinked debit remains Grocery spending, plus its bill reserve:
// 2000 - (400 + 80) - 80 = 1440. Two due bills reserve 160:
// 2000 - (400 + 80) - 160 = 1360. No household inputs.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const NAME = 'Invented Alpha Net';
const OTHER = 'Invented Beta Net';
const START = '2026-10-09';
const DUE = '2026-10-12';
function world(notes, twoBills = false) {
  const w = H.baseWorld('2026-10-14');
  w.income[0].amount = 2000;
  w.budget = [{ ...w.budget[0], plannedPayday: 400 }];
  const bill = (id, name) => ({
    id, label: name, payee: name, amount: 80, frequency: 'monthly', day: 12,
    confidence: 'confirmed', account: 'chequing-a', payingAccount: 'chequing-a',
    rule: { lunchMoneyItemNames: [name] },
  });
  w.bills = [bill('alpha', NAME), ...(twoBills ? [bill('beta', OTHER)] : [])];
  w.transactions = [
    H.lm({id: 1, date: START, amount: -2000, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer'}),
    H.lm({id: 2, date: '2026-10-10', amount: 400, account: 'chequing-b', category: 'Groceries', payee: 'Invented grocer'}),
    H.lm({id: 3, date: DUE, amount: 80, account: 'chequing-a', category: 'Groceries', payee: 'Invented renamed shop', notes}),
  ];
  return w;
}
function run(notes, twoBills = false) {
  H.resetCaptures();
  const w = world(notes, twoBills);
  const observed = O.observe({provider: 'lunchmoney', payload: H.rawPayload(w), accountMap: H.accountMapOf(w),
    data: H.canonicalOf(w, H.planOf(w)), identity: H.identityOf(w)});
  const links = (observed.representedEventCandidates || []).filter(c => c.id === 'alpha' || c.id === 'beta').map(c => c.id);
  const r = H.dataOf(w);
  if (r.error) throw r.error;
  const v = F.recommend(r.data.plan, F.budgetAsOf(r.data), F.budgetRecommendInputs(r.data, {periods:{monthly:[]}})).payPeriodViews.find(p => p.role === 'active');
  return { links, surplus: v.stackSummary.surplus.amount };
}
const cases = [
  ['single note', 'item: ' + NAME, false, ['alpha'], 1520],
  ['trailing LF line', 'item: ' + NAME + '\nowner decision: invented', false, ['alpha'], 1520],
  ['trailing CRLF line', 'item: ' + NAME + '\r\nowner decision: invented', false, ['alpha'], 1520],
  ['preceding CR line', 'owner decision: invented\ritem: ' + NAME, false, ['alpha'], 1520],
  ['semicolon', 'sorting note; item: ' + NAME + '; ordinary comment', false, ['alpha'], 1520],
  ['case and whitespace', 'item:  INVENTED  ALPHA NET\ncomment', false, ['alpha'], 1520],
  ['repeated same name', 'item: ' + NAME + '\nitem: ' + NAME, false, ['alpha'], 1520],
  ['different names across lines', 'item: ' + NAME + '\nitem: ' + OTHER, true, [], 1360],
  ['different names with semicolon', 'item: ' + NAME + '; item: ' + OTHER, true, [], 1360],
  ['different name after item', 'item: ' + NAME + '\nbill paid: ' + OTHER, true, [], 1360],
  ['no item prefix', NAME + '\nowner decision: invented', false, [], 1440],
  ['prefix not at part start', 'owner said item: ' + NAME, false, [], 1440],
  ['null note', null, false, [], 1440],
  ['longer name', 'item: ' + NAME + ' Extra\ncomment', false, [], 1440],
  ['bill paid marker unchanged', 'bill paid: ' + NAME + '\nowner decision: invented', false, ['alpha'], 1520],
];
let failed = 0;
for (const [label, notes, twoBills, links, surplus] of cases) {
  const actual = run(notes, twoBills);
  const expected = {links, surplus};
  console.log(label, JSON.stringify({expected,actual}));
  try { assert.deepEqual(actual, expected, label); }
  catch (e) { failed++; console.error(e.message); }
}
process.exitCode = failed ? 1 : 0;
